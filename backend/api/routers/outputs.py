"""API endpoints for browsing and downloading training run outputs."""

from datetime import datetime
from pathlib import PurePosixPath
from uuid import UUID

from django.http import FileResponse as DjangoFileResponse
from ninja import Router, Schema

from backend.api.schemas import ErrorResponse
from backend.models import ContainerExecution
from backend.services.outputs import list_output_runs, open_output_file

router = Router(tags=["outputs"])


class OutputFileResponse(Schema):
    path: str
    size_bytes: int


class OutputRunResponse(Schema):
    execution_id: UUID
    project_name: str
    entrypoint: str
    run_number: int
    state: str
    created_at: datetime
    finished_at: datetime | None
    files: list[OutputFileResponse]
    truncated: bool


@router.get("/outputs", response=list[OutputRunResponse])
def get_outputs(request):
    """List files saved by training runs, grouped by execution."""
    return list_output_runs()


@router.get(
    "/executions/{execution_id}/output",
    response={200: str, 400: ErrorResponse, 404: ErrorResponse},
)
def download_output(request, execution_id: UUID, path: str):
    """Download one saved output file from an execution's output directory."""
    execution = ContainerExecution.objects.filter(pk=execution_id).first()
    if execution is None:
        return 404, {"detail": "Execution not found."}

    try:
        output = open_output_file(execution, path)
    except ValueError as exc:
        return 400, {"detail": str(exc)}
    except (FileNotFoundError, NotADirectoryError, OSError):
        return 404, {"detail": "Output file not found."}

    return DjangoFileResponse(
        output, as_attachment=True, filename=PurePosixPath(path).name
    )
