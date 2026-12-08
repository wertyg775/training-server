"""GPU resource sampling and the single-GPU monitoring overview."""

import logging

from django.conf import settings
from django.utils import timezone

from backend.models import (
    ContainerExecution,
    ResourceSample,
    TrainingJob,
    WorkerHeartbeat,
)
from backend.services.states import ACTIVE_EXECUTIONS

logger = logging.getLogger(__name__)

# At the default 20s worker tick this keeps ~4 hours of history per run.
MAX_SAMPLES_PER_EXECUTION = 720

# Points served to the overview charts; the rest stays queryable in the DB.
SAMPLES_SHOWN = 60

# The worker ticks every ~20s; anything past this is reported as offline.
HEARTBEAT_STALE_SECONDS = 90


def record_heartbeat(gpus):
    """Upsert the singleton heartbeat row; never raises into the tick."""
    try:
        WorkerHeartbeat.objects.update_or_create(
            pk=WorkerHeartbeat.HEARTBEAT_ID,
            defaults={
                "last_seen": timezone.now(),
                "gpus": list(gpus),
                "id": WorkerHeartbeat.HEARTBEAT_ID,
            },
        )
    except Exception:
        logger.exception("Could not record the worker heartbeat")


def parse_gpu_sample(raw):
    """Parse an `utilization, used, total` nvidia-smi CSV line into floats.

    Returns (utilization, used_mib, total_mib), or None when the line is
    malformed or the values are out of range.
    """
    if not isinstance(raw, str) or not raw.strip():
        return None

    parts = [part.strip() for part in raw.strip().splitlines()[-1].split(",")]
    if len(parts) != 3:
        return None

    try:
        utilization, used, total = (float(part) for part in parts)
    except ValueError:
        return None

    if not 0 <= utilization <= 100 or used < 0 or not 0 < total or used > total:
        return None
    return utilization, used, total


def sample_execution(execution, executor):
    """Store one resource sample for a running execution and trim the cap.

    Sampling is a side channel: failures are logged but never affect the
    training lifecycle. Returns the stored sample, or None.
    """
    try:
        parsed = parse_gpu_sample(executor.gpu_sample(execution.assigned_gpu))
        if parsed is None:
            logger.warning("Unparseable GPU sample for execution %s", execution.pk)
            return None

        sample = ResourceSample.objects.create(
            execution=execution,
            utilization=parsed[0],
            memory_used_mib=parsed[1],
            memory_total_mib=parsed[2],
        )

        stale = ResourceSample.objects.filter(execution=execution).exclude(
            pk__in=(
                ResourceSample.objects.filter(execution=execution)
                .values_list("pk", flat=True)
                .order_by("-sampled_at", "-id")[:MAX_SAMPLES_PER_EXECUTION]
            )
        )
        if stale.exists():
            stale.delete()

        return sample
    except Exception:
        logger.exception(
            "Could not sample GPU resources for execution %s", execution.pk
        )
        return None


def _worker_status():
    """Return the worker heartbeat timestamp, staleness flag, and reported GPUs."""
    heartbeat = WorkerHeartbeat.objects.filter(pk=WorkerHeartbeat.HEARTBEAT_ID).first()
    if heartbeat is None:
        return {"last_seen": None, "stale": True, "gpus": []}

    return {
        "last_seen": heartbeat.last_seen,
        "stale": heartbeat.last_seen
        <= timezone.now() - timezone.timedelta(seconds=HEARTBEAT_STALE_SECONDS),
        "gpus": heartbeat.gpus,
    }


def _gpu_state(gpu, attempt):
    """Build one GPU's overview entry: busy state, current job, and recent samples."""
    latest = (
        attempt.resource_samples.order_by("-sampled_at", "-id").first()
        if attempt
        else None
    )

    samples = []
    if attempt:
        series = list(
            attempt.resource_samples.order_by("-sampled_at", "-id")[:SAMPLES_SHOWN]
        )
        series.reverse()
        samples = [
            {
                "utilization": sample.utilization,
                "memory_used_mib": sample.memory_used_mib,
                "sampled_at": sample.sampled_at,
            }
            for sample in series
        ]

    job = attempt.training_job if attempt else None
    return {
        "id": gpu,
        "busy": attempt is not None,
        "current_job": (
            {
                "id": job.pk,
                "execution_id": attempt.pk,
                "project_id": job.project_id,
                "project_name": job.project.name,
                "entrypoint": job.entrypoint,
                "started_at": attempt.started_at,
            }
            if job
            else None
        ),
        "utilization": latest.utilization if latest else None,
        "memory_used_mib": latest.memory_used_mib if latest else None,
        "memory_total_mib": latest.memory_total_mib if latest else None,
        "samples": samples,
    }


def monitoring_overview():
    """Return the single-GPU resource overview: worker, GPUs, and queued jobs."""
    worker = _worker_status()
    gpus = worker["gpus"] or list(settings.TRAINING_GPUS)

    # One active execution at most per GPU, enforced by the reservation
    # constraint; assigned values are resolved UUIDs after normalization.
    attempts = {
        attempt.assigned_gpu: attempt
        for attempt in ContainerExecution.objects.filter(state__in=ACTIVE_EXECUTIONS)
        .exclude(assigned_gpu="")
        .select_related("training_job__project")
    }

    now = timezone.now()
    queue = []
    for position, job in enumerate(
        TrainingJob.objects.filter(status="queued")
        .select_related("project")
        .order_by("created_at", "id")
    ):
        queue.append(
            {
                "position": position + 1,
                "id": job.pk,
                "project_id": job.project_id,
                "project_name": job.project.name,
                "entrypoint": job.entrypoint,
                "requested_gpu": job.requested_gpu,
                "created_at": job.created_at,
                "waited_seconds": max(0.0, (now - job.created_at).total_seconds()),
            }
        )

    return {
        "worker": {
            "last_seen": worker["last_seen"],
            "stale": worker["stale"],
        },
        "gpus": [_gpu_state(gpu, attempts.get(gpu)) for gpu in gpus],
        "queue": queue,
        "queue_depth": len(queue),
    }
