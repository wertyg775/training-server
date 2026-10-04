"""Shared lifecycle vocabulary for training jobs and container executions.

A training request moves through: submit → queued → building → starting
→ running → finished / failed / cancelled, with "checked" as an interim
gate when a startup check is requested. Container executions mirror the
same phases at the attempt level (building/starting/running are "active").

Values mirror the model enums (TrainingJob.Status, ContainerExecution.State);
TextChoices members are strings, so they work directly in ORM filters and
comparisons. The constraint conditions in backend/models.py intentionally
keep literal string lists because they are serialized into migrations.
"""

from datetime import timedelta

from backend.models import ContainerExecution, TrainingJob

# Execution states that hold a reservation (job row lock, GPU slot).
ACTIVE_EXECUTIONS = [
    ContainerExecution.State.BUILDING,
    ContainerExecution.State.STARTING,
    ContainerExecution.State.RUNNING,
]

# Job statuses considered complete: no further work will be scheduled.
ENDED_JOB_STATUSES = [
    TrainingJob.Status.FINISHED,
    TrainingJob.Status.FAILED,
    TrainingJob.Status.CANCELLED,
]

# Errors and captured logs are truncated to this many characters.
ERROR_TEXT_LIMIT = 8000

# A startup-checked container is observed for this long before stopping.
STARTUP_CHECK_SECONDS = 30

# A reserved start may take this long before its container must exist.
BUILD_START_GRACE = timedelta(minutes=5)

# A builder process may be restarted this many times after interruption.
MAX_BUILD_ATTEMPTS = 3


def bounded(text):
    """Truncate an error or log payload to the stored limit."""
    return text[-ERROR_TEXT_LIMIT:]


def parse_state_time(value):
    """Parse a Docker state timestamp; None when absent or a zero-time.

    Docker reports zero times as year 1 (or 1970); treat those as "never".
    """
    from django.utils.dateparse import parse_datetime

    parsed = parse_datetime(value or "")
    return parsed if parsed is not None and parsed.year >= 2000 else None
