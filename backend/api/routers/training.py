"""API endpoints for training jobs, startup checks, metrics, logs, and Dockerfiles."""

from datetime import datetime
from uuid import UUID

from django.core.exceptions import ValidationError
from django.http import HttpResponse
from ninja import Router, Schema
from pydantic import Field

from backend.api.schemas import DatasetResponse, ErrorResponse
from backend.models import MetricPoint, Project, TrainingJob
from backend.services.metrics import (
    ingest_metrics_file,
    job_progress,
    selected_execution,
)
from backend.services.projects import ProjectNotReady
from backend.services.training import (
    confirm_training,
    list_training_jobs,
    submit_training,
)

router = Router(tags=["training"])


class TrainingRequest(Schema):
    entrypoint: str = Field(min_length=1, max_length=1024)
    epochs: int | None = Field(default=None, strict=True, ge=1, le=2147483647)
    dataset_target: str = Field(default="", max_length=1024)
    dataset_id: UUID | None = None
    requested_gpu: str = Field(
        default="0", pattern=r"^(?:[0-9]+|GPU-[a-fA-F0-9-]+)$", max_length=128
    )


class TrainingResponse(Schema):
    id: UUID
    project_id: UUID
    entrypoint: str
    arguments: list[str]
    requested_gpu: str
    dockerfile_source: str
    startup_check: bool
    dataset_target: str
    environment_validation: dict
    created_at: datetime
    status: str
    finished_at: datetime | None
    error: str
    dataset: DatasetResponse | None


class TrainingJobListResponse(Schema):
    id: UUID
    project_id: UUID
    project_name: str
    startup_check: bool
    entrypoint: str
    status: str
    requested_gpu: str
    created_at: datetime
    finished_at: datetime | None
    error: str
    dataset: DatasetResponse | None


class ProgressResponse(Schema):
    epoch_current: int | None
    epoch_total: int | None
    elapsed_seconds: float | None
    eta_seconds: float | None


class ExecutionSummaryResponse(Schema):
    """The active or newest attempt, so the run page can show its outcome."""

    id: UUID
    state: str
    assigned_gpu: str
    exit_code: int | None
    started_at: datetime | None
    finished_at: datetime | None


class TrainingDetailResponse(TrainingResponse):
    active_execution_id: UUID | None
    execution: ExecutionSummaryResponse | None
    progress: ProgressResponse | None


class MetricPointResponse(Schema):
    step: int
    epoch: int
    value: float
    logged_at: datetime


class MetricSeriesResponse(Schema):
    name: str
    points: list[MetricPointResponse]


class LogsResponse(Schema):
    lines: list[str]


@router.get("/training-jobs", response=list[TrainingJobListResponse])
def get_training_jobs(request):
    """List all training jobs across projects, newest first."""
    return list_training_jobs()


@router.post(
    "/{project_id}/training-jobs",
    response={
        201: TrainingResponse,
        400: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
    },
)
def create_training_request(request, project_id: UUID, payload: TrainingRequest):
    """Queue a startup check; a successful check must be explicitly submitted."""
    try:
        return 201, submit_training(
            project_id,
            payload.entrypoint,
            payload.epochs,
            payload.dataset_id,
            payload.requested_gpu,
            payload.dataset_target,
            startup_check=True,
        )
    except Project.DoesNotExist:
        return 404, {"detail": "Project not found."}
    except ProjectNotReady as exc:
        return 409, {"detail": str(exc)}
    except ValidationError as exc:
        return 400, {"detail": " ".join(exc.messages)}
    except ValueError as exc:
        return 400, {"detail": str(exc)}


@router.get(
    "/{project_id}/training-jobs/{job_id}",
    response={200: TrainingDetailResponse, 404: ErrorResponse},
)
def get_training_request(request, project_id: UUID, job_id: UUID):
    """Return job details, its active or latest execution, and training progress."""
    job = TrainingJob.objects.filter(pk=job_id, project_id=project_id).first()
    if job is None:
        return 404, {"detail": "Training request not found."}

    execution = selected_execution(job)

    return {
        "id": job.pk,
        "project_id": job.project_id,
        "entrypoint": job.entrypoint,
        "arguments": job.arguments,
        "requested_gpu": job.requested_gpu,
        "dockerfile_source": job.dockerfile_source,
        "startup_check": job.startup_check,
        "dataset_target": job.dataset_target,
        "environment_validation": job.environment_validation,
        "created_at": job.created_at,
        "status": job.status,
        "finished_at": job.finished_at,
        "error": job.error,
        "dataset": job.dataset,
        "active_execution_id": execution.pk if execution else None,
        "execution": (
            {
                "id": execution.pk,
                "state": execution.state,
                "assigned_gpu": execution.assigned_gpu,
                "exit_code": execution.exit_code,
                "started_at": execution.started_at,
                "finished_at": execution.finished_at,
            }
            if execution
            else None
        ),
        "progress": None if job.startup_check else job_progress(job),
    }


@router.get(
    "/{project_id}/training-jobs/{job_id}/metrics",
    response={200: list[MetricSeriesResponse], 404: ErrorResponse},
)
def get_training_metrics(
    request,
    project_id: UUID,
    job_id: UUID,
    names: str = "",
    execution_id: UUID | None = None,
):
    """Return per-series metric points, newest last, for an execution of this job.

    Defaults to the active execution, else the newest attempt. While running,
    the metrics file is ingested first so polling sees fresh per-epoch data.
    """
    job = TrainingJob.objects.filter(pk=job_id, project_id=project_id).first()
    if job is None:
        return 404, {"detail": "Training request not found."}

    if execution_id is not None:
        execution = job.executions.filter(pk=execution_id).first()
        if execution is None:
            return 404, {"detail": "Execution not found."}
    else:
        execution = selected_execution(job)

    if execution is None:
        return []

    if execution.state == "running":
        try:
            ingest_metrics_file(execution)
        except (OSError, ValueError):
            # Serve already-stored points when the output file is unavailable.
            pass

    points = MetricPoint.objects.filter(execution=execution)
    wanted = {name.strip() for name in names.split(",") if name.strip()}
    if wanted:
        points = points.filter(name__in=wanted)

    series: dict[str, list] = {}
    for point in points.order_by("epoch", "step", "logged_at"):
        series.setdefault(point.name, []).append(
            {
                "step": point.step,
                "epoch": point.epoch,
                "value": point.value,
                "logged_at": point.logged_at,
            }
        )

    return [{"name": name, "points": values} for name, values in series.items()]


@router.get(
    "/{project_id}/training-jobs/{job_id}/logs",
    response={200: LogsResponse, 404: ErrorResponse},
)
def get_training_logs(request, project_id: UUID, job_id: UUID, tail: int = 200):
    """Return recent container log lines of the active or newest execution."""
    job = TrainingJob.objects.filter(pk=job_id, project_id=project_id).first()
    if job is None:
        return 404, {"detail": "Training request not found."}

    execution = selected_execution(job)
    lines = execution.log_tail.splitlines() if execution else []
    tail = max(1, min(tail, 1000))

    return {"lines": lines[-tail:]}


@router.get(
    "/{project_id}/training-jobs/{job_id}/dockerfile",
    response={200: str, 404: ErrorResponse},
)
def download_training_dockerfile(request, project_id: UUID, job_id: UUID):
    """Download the project or generated Dockerfile saved on the training job."""
    job = TrainingJob.objects.filter(pk=job_id, project_id=project_id).first()
    if job is None or not job.dockerfile_source:
        return 404, {"detail": "Training Dockerfile not found."}

    response = HttpResponse(job.dockerfile, content_type="text/plain; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="Dockerfile"'
    return response


@router.post(
    "/{project_id}/training-jobs/{job_id}/submit",
    response={200: TrainingResponse, 400: ErrorResponse, 404: ErrorResponse},
)
def submit_checked_training(request, project_id: UUID, job_id: UUID):
    """Confirm a passed startup check and queue the job for full training."""
    try:
        return confirm_training(project_id, job_id)
    except TrainingJob.DoesNotExist:
        return 404, {"detail": "Training request not found."}
    except ValueError as exc:
        return 400, {"detail": str(exc)}
