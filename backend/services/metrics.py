"""Ingest per-epoch training metrics and logs from output files and stdout."""

import json
import logging
import math
import re
from datetime import datetime
from datetime import timezone as dt_timezone
from pathlib import Path

from django.conf import settings
from django.db.models import Count, Min
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from backend.models import MetricPoint

logger = logging.getLogger(__name__)

METRICS_FILE = "metrics.jsonl"
LOG_FILE = "logs.txt"
ACTIVE_STATES = ["building", "starting", "running"]
NAME_PATTERN = re.compile(r"[a-z0-9_][a-z0-9_.-]{0,63}")
LOG_TAIL_CHARS = 8_000
MAX_POINTS_PER_NAME = 10_000

# Docker timestamps are RFC 3339 with nanosecond precision and a zone suffix.
LOG_TIMESTAMP = re.compile(
    r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})) (.*)$"
)


def selected_execution(job):
    """Return the active execution, else the newest attempt of this job."""
    return (
        job.executions.filter(state__in=ACTIVE_STATES).first() or job.executions.last()
    )


def epoch_total(job):
    """Return total epochs when the job was submitted with --epochs, else None."""
    arguments = job.arguments
    for index, argument in enumerate(arguments[:-1]):
        if argument == "--epochs":
            try:
                total = int(arguments[index + 1])
            except (TypeError, ValueError):
                return None
            return total if total > 0 else None
    return None


# Ingestion


def _counter(value):
    """Return a non-negative integer for epoch/step fields, else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int) and value >= 0:
        return value
    if isinstance(value, float) and value >= 0 and value.is_integer():
        return int(value)
    return None


def _points_from_record(execution, record, logged_at):
    """Build metric points for one parsed JSON record; skip invalid fields."""
    points = []

    epoch = _counter(record.get("epoch", 0))
    step = _counter(record.get("step", 0))
    if epoch is None or step is None:
        return points

    timestamp = record.get("timestamp")
    if isinstance(timestamp, str):
        parsed = parse_datetime(timestamp)
        if parsed is not None:
            logged_at = parsed

    for name, value in record.items():
        if name in {"epoch", "step", "timestamp"} or isinstance(value, bool):
            continue
        if not isinstance(value, (int, float)):
            continue
        try:
            number = float(value)
        except (OverflowError, ValueError):
            continue
        if not math.isfinite(number) or not NAME_PATTERN.fullmatch(name):
            continue

        points.append(
            MetricPoint(
                execution=execution,
                name=name,
                value=number,
                epoch=epoch,
                step=step,
                logged_at=logged_at,
            )
        )

    return points


def _insert_points(execution, points):
    """Insert points, ignoring duplicates and capping each series."""
    if not points:
        return 0

    names = {point.name for point in points}
    counts = dict(
        MetricPoint.objects.filter(execution=execution, name__in=names)
        .values_list("name")
        .annotate(total=Count("id"))
    )

    fresh = []
    taken = {}
    for point in points:
        name = point.name
        if counts.get(name, 0) + taken.get(name, 0) >= MAX_POINTS_PER_NAME:
            continue
        taken[name] = taken.get(name, 0) + 1
        fresh.append(point)

    if fresh:
        MetricPoint.objects.bulk_create(fresh, ignore_conflicts=True)
    return len(fresh)


def ingest_metrics_file(execution):
    """Ingest new complete lines from the execution's metrics.jsonl file.

    The file lives on the host bind mount of /output, so this needs no Docker
    access and works while the container runs. Re-ingestion is idempotent
    through the unique metric point constraint.
    """
    if not execution.output_path:
        return 0

    path = Path(execution.output_path) / METRICS_FILE
    state = execution.metrics_state or {}
    offset = state.get("metrics_offset", 0)
    if not isinstance(offset, int) or offset < 0:
        offset = 0

    try:
        with path.open("rb") as handle:
            if handle.seek(0, 2) < offset:
                # The file was truncated or replaced with a shorter one.
                offset = 0
            handle.seek(offset)
            chunk = handle.read()
    except (FileNotFoundError, NotADirectoryError):
        return 0

    # Wait for a trailing newline so partial writes are retried on the next pass.
    if b"\n" not in chunk:
        return 0

    consumed = chunk.rfind(b"\n") + 1
    text = chunk[:consumed].decode("utf-8", "replace")

    points = []
    now = timezone.now()
    for line in text.splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict):
            points.extend(_points_from_record(execution, record, now))

    inserted = _insert_points(execution, points)
    execution.metrics_state = {**state, "metrics_offset": offset + consumed}
    execution.save(update_fields=["metrics_state"])
    return inserted


# Log capture


def _parse_log_timestamp(raw):
    """Parse a Docker RFC 3339 nanosecond timestamp into an aware datetime."""
    match = re.fullmatch(
        r"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.?(\d*)?(Z|[+-]\d{2}:?\d{2})", raw
    )
    if match is None:
        return None

    base, fraction, zone = match.groups()
    micros = int((fraction or "").ljust(6, "0")[:6]) if fraction else 0
    if zone == "Z":
        zone = "+00:00"
    elif ":" not in zone:
        zone = zone[:3] + ":" + zone[3:]

    try:
        stamp = datetime.fromisoformat(f"{base}.{micros:06d}{zone}")
    except ValueError:
        return None
    return stamp if stamp.tzinfo is not None else stamp.replace(tzinfo=dt_timezone.utc)


def _log_path(execution_id):
    """Return the worker log file path for an execution, creating its directory."""
    directory = Path(settings.TRAINING_WORK_ROOT).resolve() / str(execution_id)
    directory.mkdir(parents=True, exist_ok=True)
    return directory / LOG_FILE


def refresh_logs(execution, executor, container):
    """Incrementally capture container logs and ingest stdout metric lines.

    Docker's --since filter is inclusive, so lines are also compared against
    the last captured timestamp; equal-timestamp boundary lines are dropped.
    """
    state = execution.metrics_state or {}
    since = state.get("log_ts", "")
    if not isinstance(since, str):
        since = ""

    boundary = _parse_log_timestamp(since) if since else None
    stdout, stderr = executor.logs_since(container, since)

    collected = []  # (timestamp or None, content) in capture order
    append_message = True
    for stream in (stdout, stderr):
        for line in stream.splitlines():
            match = LOG_TIMESTAMP.match(line)
            if match is None:
                if append_message:
                    # Continuation line of the preceding timestamped message.
                    collected.append((None, line))
                continue

            raw, content = match.groups()
            when = _parse_log_timestamp(raw)
            if when is not None and boundary is not None and when <= boundary:
                append_message = False
                continue

            append_message = True
            collected.append((when, content))
            if when is not None and (boundary is None or when > boundary):
                boundary, since = when, raw

    if not collected:
        return ""

    now = timezone.now()
    points = []
    for stamp, content in collected:
        try:
            record = json.loads(content)
        except ValueError:
            continue
        if isinstance(record, dict):
            points.extend(_points_from_record(execution, record, stamp or now))
    _insert_points(execution, points)

    text = "\n".join(content for _, content in collected) + "\n"
    with _log_path(execution.pk).open("a", encoding="utf-8") as handle:
        handle.write(text)

    execution.log_tail = (execution.log_tail + text)[-LOG_TAIL_CHARS:]
    if since:
        execution.metrics_state = {**state, "log_ts": since}
    execution.save(update_fields=["log_tail", "metrics_state"])
    return text


def monitor_execution(execution, executor, container):
    """Worker hook: ingest metrics and capture logs for a real execution.

    Monitoring is a side channel: its failures are logged but must never
    advance, block, or fail the training lifecycle itself.
    """
    if execution.training_job.startup_check:
        return

    try:
        ingest_metrics_file(execution)
    except Exception:  # noqa: BLE001 - side channel, see docstring
        logger.exception("Could not ingest metrics for execution %s", execution.pk)

    try:
        refresh_logs(execution, executor, container)
    except Exception:  # noqa: BLE001 - side channel, see docstring
        logger.exception("Could not capture logs for execution %s", execution.pk)


# Progress


def job_progress(job):
    """Return epoch progress, elapsed time, and ETA for the current execution."""
    execution = selected_execution(job)
    if execution is None:
        return None

    total = epoch_total(job)
    current = (
        MetricPoint.objects.filter(execution=execution, epoch__gt=0)
        .order_by("-epoch")
        .values_list("epoch", flat=True)
        .first()
    )

    elapsed = None
    if execution.started_at:
        end = execution.finished_at or timezone.now()
        elapsed = (end - execution.started_at).total_seconds()

    eta = None
    if total and current and current >= 2 and execution.started_at:
        # Estimate remaining time from the rolling average of the last 4 epoch gaps.
        stamps = list(
            MetricPoint.objects.filter(execution=execution, epoch__gt=0)
            .values("epoch")
            .annotate(seen=Min("logged_at"))
            .order_by("epoch")
            .values_list("seen", flat=True)
        )[-5:]
        gaps = [
            (later - earlier).total_seconds()
            for earlier, later in zip(stamps, stamps[1:])
            if later >= earlier
        ]
        if gaps:
            eta = (sum(gaps) / len(gaps)) * max(0, total - current)

    return {
        "epoch_current": current,
        "epoch_total": total,
        "elapsed_seconds": elapsed,
        "eta_seconds": eta,
    }
