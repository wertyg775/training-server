from datetime import datetime
from uuid import UUID

from django.core.exceptions import ValidationError
from django.http import HttpResponse
from ninja import Router, Schema
from pydantic import Field

from backend.api.schemas import DatasetResponse, ErrorResponse
from backend.models import Project, TrainingJob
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
    response={200: TrainingResponse, 404: ErrorResponse},
)
def get_training_request(request, project_id: UUID, job_id: UUID):
    job = TrainingJob.objects.filter(pk=job_id, project_id=project_id).first()
    if job is None:
        return 404, {"detail": "Training request not found."}
    return job


@router.get(
    "/{project_id}/training-jobs/{job_id}/dockerfile",
    response={200: str, 404: ErrorResponse},
)
def download_training_dockerfile(request, project_id: UUID, job_id: UUID):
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
    try:
        return confirm_training(project_id, job_id)
    except TrainingJob.DoesNotExist:
        return 404, {"detail": "Training request not found."}
    except ValueError as exc:
        return 400, {"detail": str(exc)}
