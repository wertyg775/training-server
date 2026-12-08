"""ContainerExecution lifecycle operations with durable job state."""

from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone

from backend.docker_executor import DockerExecutor
from backend.models import ContainerExecution, Dataset, TrainingJob
from backend.services.datasets import hold_dataset
from backend.services.states import ACTIVE_EXECUTIONS, ENDED_JOB_STATUSES, bounded


def list_executions():
    """Return execution attempts across projects, newest first."""
    return (
        ContainerExecution.objects.select_related("training_job__project")
        .annotate(
            project_id=F("training_job__project_id"),
            project_name=F("training_job__project__name"),
            entrypoint=F("training_job__entrypoint"),
        )
        .order_by("-created_at", "-id")
    )


class GPUUnavailable(ValueError):
    """Raised when the requested GPU or job reservation is already held."""


def resolve_gpu(requested, devices):
    """Normalize a requested GPU index or UUID against available host devices."""
    requested = str(requested).strip()
    if requested.isdigit():
        requested = str(int(requested))

    gpu = devices.get(requested, requested)
    if gpu not in devices.values():
        raise ValueError(f"GPU {requested} is not available on this host.")
    return gpu


def reserve_job(job_id, devices, *, image="", queued_only=False):
    """Reserve a job and its GPU by creating an active ContainerExecution.

    Uniqueness constraints on active executions enforce the reservation across
    concurrent workers. Returns None when `queued_only` skips a non-queued or
    pending-cancel job.
    """
    try:
        with transaction.atomic():
            job = TrainingJob.objects.select_for_update().get(pk=job_id)
            if queued_only and job.status != "queued":
                return None
            if (
                job.status in ["building", "running"]
                or job.executions.filter(state__in=ACTIVE_EXECUTIONS).exists()
            ):
                raise ValueError("This job already has an active execution.")
            if job.cancel_requested_at and job.status == "queued":
                return None

            gpu = resolve_gpu(job.requested_gpu, devices)
            occupied = ContainerExecution.objects.filter(
                state__in=ACTIVE_EXECUTIONS
            ).values_list("assigned_gpu", flat=True)
            # Honor reservations from before UUID normalization, too.
            if any(
                not value or resolve_gpu(value, devices) == gpu for value in occupied
            ):
                raise GPUUnavailable(
                    f"GPU {job.requested_gpu} already has an active job."
                )

            hold_dataset(job)

            attempt = ContainerExecution(
                training_job=job,
                assigned_gpu=gpu,
                state="starting" if image else "building",
                image_digest=image,
            )
            attempt.output_path = str(
                Path(settings.TRAINING_OUTPUT_ROOT).resolve()
                / str(job.pk)
                / str(attempt.pk)
            )
            attempt.save()

            job.status = "running" if image else "building"
            job.finished_at = None
            job.cancel_requested_at = None
            job.error = ""
            job.save(
                update_fields=["status", "finished_at", "cancel_requested_at", "error"]
            )
            return attempt
    except IntegrityError as exc:
        # A simultaneous claimant won either the job or the GPU reservation.
        raise GPUUnavailable(
            "The job or its GPU was claimed by another process."
        ) from exc


def _finish_job(job, status, completed, error=""):
    """Persist a job's terminal state and start the 24-hour dataset expiry."""
    job.status = status
    job.finished_at = completed
    job.error = bounded(error)
    job.save(update_fields=["status", "finished_at", "error"])

    if job.dataset_id:
        dataset = Dataset.objects.select_for_update().get(pk=job.dataset_id)
        dataset.expires_at = completed + timedelta(days=1)
        dataset.save(update_fields=["expires_at"])


def finish_execution(
    execution_id, *, completed=None, exit_code=None, error="", succeeded=False
):
    """Finalize an active execution and mirror its outcome onto the job.

    Caller must hold the operation lock and establish that training has stopped.
    """
    initial = ContainerExecution.objects.get(pk=execution_id)

    with transaction.atomic():
        job = TrainingJob.objects.select_for_update().get(pk=initial.training_job_id)
        attempt = ContainerExecution.objects.select_for_update().get(pk=execution_id)
        if attempt.state not in ACTIVE_EXECUTIONS:
            return attempt

        status = (
            "cancelled"
            if job.cancel_requested_at
            else "finished"
            if succeeded
            else "failed"
        )
        completed = completed or timezone.now()

        attempt.state = "succeeded" if status == "finished" else status
        attempt.finished_at = completed
        attempt.exit_code = exit_code
        attempt.error = bounded(error)
        attempt.save()

        if job.startup_check and status == "finished":
            status = "checked"
        _finish_job(job, status, completed, error)
        return attempt


def fail_queued_job(job_id, error):
    """Mark a still-queued job as failed (or cancelled if cancellation won)."""
    with transaction.atomic():
        job = TrainingJob.objects.select_for_update().get(pk=job_id)
        if job.status == "queued":
            _finish_job(
                job,
                "cancelled" if job.cancel_requested_at else "failed",
                timezone.now(),
                str(error),
            )


def queue_retry(job_id):
    """Re-queue an ended job after re-acquiring its dataset hold."""
    with transaction.atomic():
        job = TrainingJob.objects.select_for_update().get(pk=job_id)
        if (
            job.status not in ENDED_JOB_STATUSES
            or job.executions.filter(state__in=ACTIVE_EXECUTIONS).exists()
        ):
            raise ValueError("Only a completed job can be queued for retry.")

        hold_dataset(job)

        if job.startup_check:
            job.environment_validation = {}
            job.save(update_fields=["environment_validation"])

        job.status, job.error = "queued", ""
        job.finished_at = job.cancel_requested_at = None
        job.save(
            update_fields=["status", "error", "finished_at", "cancel_requested_at"]
        )

    return job


def start_job(job_id, image, executor=None):
    """Reserve and start a job directly from a pre-built Docker image."""
    if not image or image.startswith("-"):
        raise ValueError("Supply a built image name.")

    executor = executor or DockerExecutor()
    attempt = reserve_job(job_id, executor.gpu_devices(), image=image)
    if attempt is None:
        raise ValueError("Job cancellation is pending.")

    return reconcile_execution(attempt.pk, executor)


def cancel_job(job_id, executor=None):
    """Request cancellation of a queued, building, or running job."""
    with transaction.atomic():
        job = TrainingJob.objects.select_for_update().get(pk=job_id)
        if job.status not in ["queued", "building", "running"]:
            raise ValueError("This job has already ended.")

        job.cancel_requested_at = timezone.now()
        job.save(update_fields=["cancel_requested_at"])

        attempt = job.executions.filter(state__in=ACTIVE_EXECUTIONS).first()
        if attempt is None:
            _finish_job(job, "cancelled", job.cancel_requested_at)
            return

    # Building cancellation is observed by the worker/build process. No Docker or
    # filesystem access occurs while holding the job's database lock.
    if attempt.state != "building":
        reconcile_execution(attempt.pk, executor)


# Re-exported so existing `from backend.services.executions import ...` users
# (routers, tests) keep working after the machinery decomposition. A bottom
# import is required to avoid an import cycle with the jobs package.
from backend.jobs.reconciliation import reconcile_execution  # noqa: E402
