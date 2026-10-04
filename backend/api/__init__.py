from ninja import NinjaAPI

from backend.api.routers.executions import router as executions_router
from backend.api.routers.health import router as health_router
from backend.api.routers.monitoring import router as monitoring_router
from backend.api.routers.outputs import router as outputs_router
from backend.api.routers.projects import router as projects_router
from backend.api.routers.training import router as training_router

api = NinjaAPI(title="Training Server API", version="0.1.0")
api.add_router("/health", health_router)
api.add_router("/monitoring", monitoring_router)
api.add_router("/projects", training_router)
api.add_router("/projects", executions_router)
api.add_router("/projects", outputs_router)
# Registered last so literal paths (/training-jobs, /executions, ...) never
# shadow the /{project_id} routes above.
api.add_router("/projects", projects_router)
