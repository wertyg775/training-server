"""API endpoints for listing container execution attempts."""

from datetime import datetime
from uuid import UUID

from ninja import Router, Schema

from backend.services.executions import list_executions

router = Router(tags=["executions"])


class ExecutionListResponse(Schema):
    id: UUID
    training_job_id: UUID
    project_id: UUID
    project_name: str
    entrypoint: str
    state: str
    assigned_gpu: str
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    exit_code: int | None
    error: str


@router.get("/executions", response=list[ExecutionListResponse])
def get_executions(request):
    """List all execution attempts across projects, newest first."""
    return list_executions()
