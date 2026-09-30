# Progress

- Moved `DockerExecutor` from `src/training_server/executor.py` to `backend/docker_executor.py`; deleted the deprecated CLI (`src/training_server`), removed the `train-submit`/`gpu-runner` entry points from pyproject, and repointed services/tests/docs to the new module.

- Moved all backend tests to the canonical root-level `tests/` package (`backend/tests.py` renamed to `tests/test_projects.py`); `manage.py test tests` now runs the full suite including the executor tests, replacing the separate `unittest discover` command.
- Split the API `projects` router into four routers mirroring the service modules: `projects` (list/ready, ZIP & Git import, file browsing, datasets), `training` (job list, create/get/confirm, Dockerfile download), `executions` (execution list), and `outputs` (output runs, output download); shared schemas moved to `backend/api/schemas.py`, all URLs unchanged.
- Consolidated backend services into four page aligned modules: projects, training, executions, and outputs.
- Updated API, management command, build subprocess, and test imports for the service refactor.
- Added project imports and browsing, dataset uploads, and immutable snapshot export.
- Added training request preparation, Dockerfile generation, startup checks, and environment validation.
- Added a persistent worker with image builds, GPU reservations, execution recovery, and dataset retention cleanup.
- Added Projects, Training Jobs, Executions, and Outputs pages with file browsing and downloads.
