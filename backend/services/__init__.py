"""Request-facing service layer, 1:1 with the API routers.

Every module here is reachable from an HTTP request (see backend/api/routers).
Background machinery that advances job state outside the request cycle lives
in backend/jobs instead; shared lifecycle vocabulary is in backend.services.states.
"""
