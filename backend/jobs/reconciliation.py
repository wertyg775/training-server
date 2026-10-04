"""Reconcile container executions against the Docker daemon."""

import shutil
import subprocess
from datetime import timedelta
from pathlib import Path

from django.utils import timezone

from backend.docker_executor import ContainerNotFound, DockerExecutor
from backend.jobs.locking import attempt_lock
from backend.models import ContainerExecution, TrainingJob
from backend.services.datasets import dataset_path
from backend.services.metrics import monitor_execution
from backend.services.states import (
    BUILD_START_GRACE,
    STARTUP_CHECK_SECONDS,
    bounded,
    parse_state_time,
)

# Errors tolerated when talking to the Docker client.
DOCKER_ERRORS = (OSError, ValueError, subprocess.SubprocessError)


def _recover_missing_container(attempt, job, executor):
    """Recover an execution whose container has disappeared.

    Returns (finished, info): exactly one is set. `finished` is a completed
    attempt when reconciliation has ended here; `info` is the inspected
    state of a freshly re-created container, letting reconciliation continue.
    """
    from backend.services.executions import finish_execution

    if job.cancel_requested_at:
        return finish_execution(attempt.pk), None
    if job.startup_check and job.environment_validation.get("status") in {
        "passed",
        "failed",
    }:
        shutil.rmtree(attempt.output_path, ignore_errors=True)
        report = job.environment_validation
        return finish_execution(
            attempt.pk,
            succeeded=report["status"] == "passed",
            error=""
            if report["status"] == "passed"
            else report.get("output", "Startup failed."),
        ), None
    if attempt.error or attempt.state == "running" or attempt.container_id:
        return finish_execution(
            attempt.pk,
            error=attempt.error or "Training container no longer exists.",
        ), None
    if not attempt.image_digest:
        if attempt.created_at > timezone.now() - BUILD_START_GRACE:
            return attempt, None
        return finish_execution(
            attempt.pk, error="Interrupted start has no saved image."
        ), None
    try:
        output = Path(attempt.output_path)
        output.mkdir(parents=True, exist_ok=True)
        container = executor.create(
            "job-" + attempt.pk.hex,
            attempt.image_digest,
            output,
            [],
            attempt.assigned_gpu,
            dataset=dataset_path(job.dataset) if job.dataset_id else None,
            **(
                {
                    "dataset_target": job.dataset_target,
                    "dataset_file": job.dataset.name
                    if not job.dataset.name.lower().endswith(".zip")
                    else "",
                }
                if job.dataset_id and job.dataset_target
                else {}
            ),
        )
        ContainerExecution.objects.filter(pk=attempt.pk).update(container_id=container)
        attempt.container_id = container
        return None, executor.inspect(container)
    except DOCKER_ERRORS as exc:
        ContainerExecution.objects.filter(pk=attempt.pk).update(error=bounded(str(exc)))
        # A failed client may still have created a container. Only a confirmed
        # absence releases the reservation; outages leave it protected.
        try:
            executor.inspect("job-" + attempt.pk.hex)
        except ContainerNotFound:
            finish_execution(attempt.pk, error=str(exc))
        except DOCKER_ERRORS:
            pass
        raise


def _start_created_container(attempt, job, executor, container):
    """Start a container still in the "created" state.

    Returns the finished attempt when startup fails and the reservation is
    released; None when the container was started.
    """
    from backend.services.executions import finish_execution

    if job.cancel_requested_at:
        return finish_execution(attempt.pk)
    try:
        executor.start(container)
    except DOCKER_ERRORS as exc:
        ContainerExecution.objects.filter(pk=attempt.pk).update(error=bounded(str(exc)))
        if (
            isinstance(exc, subprocess.CalledProcessError)
            and executor.inspect(container)["State"]["Status"] == "created"
        ):
            finish_execution(attempt.pk, error=str(exc))
        raise
    return None


def _startup_report(state, executor, container):
    """Build the persisted startup-check report from the observed state."""
    exited = state["Status"] in ["exited", "dead"]
    passed = state["Status"] == "running" or (
        state["Status"] == "exited" and state.get("ExitCode") == 0
    )
    if not exited and passed:
        message = "Started successfully (observed for 30 seconds)."
    elif passed:
        message = "Script completed successfully."
    else:
        message = "Script failed during startup."
    return {
        "status": "passed" if passed else "failed",
        "message": message,
        "output": executor.captured_logs(container),
        "finished_at": timezone.now().isoformat(),
    }


def _finish_startup_check(attempt, job, state, executor, container):
    """Conclude a startup check when it is due.

    Evaluates the observed container state against the 30-second startup
    window; returns the finished attempt, or None while still waiting.
    """
    from backend.services.executions import finish_execution

    started = attempt.started_at or parse_state_time(state.get("StartedAt", ""))
    elapsed = started is not None and timezone.now() >= started + timedelta(
        seconds=STARTUP_CHECK_SECONDS
    )
    exited = state["Status"] in ["exited", "dead"]
    if not exited and not (
        elapsed and state["Status"] in {"running", "paused", "restarting"}
    ):
        return None
    report = job.environment_validation
    if report.get("status") not in {"passed", "failed"}:
        # Persist the result before cleanup so restart recovery preserves it.
        report = _startup_report(state, executor, container)
        job.environment_validation = report
        job.save(update_fields=["environment_validation"])
    if not exited:
        executor.stop(container)
    executor.remove(container)
    shutil.rmtree(attempt.output_path, ignore_errors=True)
    return finish_execution(
        attempt.pk,
        succeeded=report["status"] == "passed",
        error=""
        if report["status"] == "passed"
        else report["message"] + "\n" + report["output"],
    )


def _finish_from_container_state(attempt, state, executor, container):
    """Record a completed container's result and finish its execution."""
    from backend.services.executions import finish_execution

    executor.capture_project_files(container, Path(attempt.output_path))
    monitor_execution(attempt, executor, container)
    completed = parse_state_time(state.get("FinishedAt", "")) or timezone.now()
    code = state.get("ExitCode")
    return finish_execution(
        attempt.pk,
        completed=completed,
        exit_code=code,
        succeeded=state["Status"] == "exited" and code == 0,
        error=state.get("Error", "")
        or (f"Container exited with code {code}." if code else ""),
    )


def _reconcile(attempt, executor):
    if attempt.state not in ["starting", "running"]:
        return attempt
    container = attempt.container_id or "job-" + attempt.pk.hex
    job = TrainingJob.objects.get(pk=attempt.training_job_id)
    try:
        info = executor.inspect(container)
    except ContainerNotFound:
        finished, info = _recover_missing_container(attempt, job, executor)
        if finished is not None:
            return finished
    state = info["State"]
    ContainerExecution.objects.filter(pk=attempt.pk).update(
        container_id=info["Id"], image_digest=info["Image"]
    )
    job.refresh_from_db()
    if state["Status"] == "created":
        finished = _start_created_container(attempt, job, executor, container)
        if finished is not None:
            return finished
        state = executor.inspect(container)["State"]
    job.refresh_from_db()
    if job.cancel_requested_at and state["Status"] in [
        "running",
        "restarting",
        "paused",
    ]:
        executor.stop(container)
        state = executor.inspect(container)["State"]
    if job.startup_check and not job.cancel_requested_at:
        finished = _finish_startup_check(attempt, job, state, executor, container)
        if finished is not None:
            return finished
    if state["Status"] in ["running", "restarting", "paused"]:
        started = parse_state_time(state.get("StartedAt", "")) or timezone.now()
        ContainerExecution.objects.filter(pk=attempt.pk).update(
            state="running", started_at=attempt.started_at or started
        )
        monitor_execution(attempt, executor, container)
    elif state["Status"] in ["exited", "dead"]:
        return _finish_from_container_state(attempt, state, executor, container)
    attempt.refresh_from_db()
    return attempt


def reconcile_execution(execution_id, executor=None):
    executor = executor or DockerExecutor()
    with attempt_lock(execution_id) as acquired:
        attempt = ContainerExecution.objects.get(pk=execution_id)
        if not acquired:
            return attempt
        return _reconcile(attempt, executor)
