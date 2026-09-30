from datetime import datetime
from uuid import UUID

from ninja import Schema


class ErrorResponse(Schema):
    detail: str


class DatasetResponse(Schema):
    id: UUID
    name: str
    size_bytes: int
    created_at: datetime
    expires_at: datetime | None
    deleted_at: datetime | None
