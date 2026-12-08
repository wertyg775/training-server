"""API endpoints for worker, GPU, and queue monitoring."""

from datetime import datetime
from uuid import UUID

from ninja import Router, Schema

from backend.services.resources import monitoring_overview

router = Router(tags=["monitoring"])


class WorkerStatusResponse(Schema):
    last_seen: datetime | None
    stale: bool


class CurrentJobResponse(Schema):
    """The job occupying a GPU, so the UI can link to its run page."""

    id: UUID
    execution_id: UUID
    project_id: UUID
    project_name: str
    entrypoint: str
    started_at: datetime | None


class SampleResponse(Schema):
    utilization: float
    memory_used_mib: float
    sampled_at: datetime


class GPUStatusResponse(Schema):
    id: str
    busy: bool
    current_job: CurrentJobResponse | None
    utilization: float | None
    memory_used_mib: float | None
    memory_total_mib: float | None
    samples: list[SampleResponse]


class QueueEntryResponse(Schema):
    position: int
    id: UUID
    project_id: UUID
    project_name: str
    entrypoint: str
    requested_gpu: str
    created_at: datetime
    waited_seconds: float


class OverviewResponse(Schema):
    worker: WorkerStatusResponse
    gpus: list[GPUStatusResponse]
    queue: list[QueueEntryResponse]
    queue_depth: int


@router.get("/overview", response=OverviewResponse)
def get_monitoring_overview(request):
    """Single-GPU resource overview: worker heartbeat, GPUs and queue."""
    return monitoring_overview()
