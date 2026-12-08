# training-server

A self-hosted homelab GPU training service with a Django + Django Ninja API, a React dashboard, and a Docker-based training worker supporting NVIDIA CUDA and AMD ROCm GPUs.

## Architecture

The service runs as three processes on a single Linux host sharing one database, Docker daemon, and local storage directory:

| Process                   | Entrypoint                        | Role                                                                                                                                                                                      |
| ------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend API**     | `manage.py runserver`           | Django + Django Ninja REST API (`/api/*`, interactive OpenAPI docs at `/api/docs`). Persists state only; performs no Docker work inside HTTP requests.                                |
| **Frontend**        | `npm --prefix frontend run dev` | React 19 + Vite dashboard (Projects, Training Jobs, Executions, Outputs, Monitoring) proxying `/api` to port `8000`.                                                                  |
| **Training worker** | `manage.py training_worker`     | Database-polling daemon that reserves GPUs, builds images in isolated subprocesses, runs and reconciles containers, ingests metrics/logs, samples GPU usage, and sweeps expired datasets. |

## Prerequisites

- **Python >= 3.11** and [`uv`](https://docs.astral.sh/uv/)
- **Node.js and npm** (for the React frontend)
- **Git**
- **For GPU training and the worker** (Linux):
  - Docker accessible to the user running the worker (`/var/run/docker.sock`)
  - **NVIDIA**: NVIDIA driver (`nvidia-smi` on `PATH`) and NVIDIA Container Toolkit
  - **AMD**: `amdgpu` / ROCm kernel driver exposing `/dev/kfd` and `/dev/dri/renderD*`

## Quick Start

### 1. Install dependencies and configure environment

```bash
uv sync
uv run pre-commit install
npm --prefix frontend ci
cp .env.example .env
```

Skip `cp .env.example .env` if you already have a `.env` file. By default, SQLite is used at `data/db.sqlite3`.

### 2. Initialize the database

```bash
mkdir -p data
uv run python manage.py migrate
uv run python manage.py seed_projects   # optional: imports the bundled examples
```

`seed_projects` is idempotent and imports `examples/smoke-training`, `examples/uv-training`, and `examples/longrun-training`.

### 3. Start the services

Start the backend, frontend, and training worker together using Honcho (reads `Procfile` and `.env`):

```bash
uv run honcho start
```

If you are developing without Docker/GPU hardware, start only the web services:

```bash
uv run honcho start backend frontend
```

Or run each service in its own terminal:

```bash
uv run python manage.py runserver 127.0.0.1:8000
npm --prefix frontend run dev
uv run python manage.py training_worker
```

Open the URL printed by Vite for the dashboard. Interactive API docs are available at `http://127.0.0.1:8000/api/docs`.
