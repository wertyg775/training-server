"""Background machinery for training jobs — NOT reachable from routers.

Everything in this package runs outside the request cycle and advances job
state between requests: the worker loop, image build coordination, container
reconciliation, and the host locks they coordinate through. The request-facing
service layer lives in backend/services (see its docstring for the placement
rule); when a module's primary contract is with a router, it belongs there.
"""
