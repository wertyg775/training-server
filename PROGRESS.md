# Progress

- Refactored `training_worker` `handle` into extracted helpers (`_worker_lock`, `_build_worker`, `_stop_event`, `_sweep`) per YAGNI for cleaner monitoring integration.
- Added `examples/longrun-training/` — 120-epoch CUDA MLP with rich per-epoch metrics on all channels, for testing the monitoring pipeline live.
- **M1 — Metric pipeline (backend)**: `MetricPoint` model + migration, `ContainerExecution.log_tail`/`metrics_state`, ingestion service (file tail + stdout JSON parse), `DockerExecutor.logs_since`, worker reconcile monitoring hooks, `/metrics` + `/logs` API endpoints, extended job detail with progress/ETA, project_id on executions list, uv-training example update, 19 tests.
- **M2 — Live run dashboard (frontend)**: `TrainingRunPage` with Live/Completed views, hand-rolled SVG `LineChart` (no chart library), polling (5s active / 15s slow / stop on terminal), shared hover crosshair, streaming log console, stat cards for completed runs, clickable Training Jobs / Executions rows, 30 frontend tests.
- Added `docs/MONITORING.md` — full monitoring & observability plan (M1+M2 implemented, M3/M4 scoped).
- Added `docs/tutorial/checkpoint-quiz.html` + `checkpoint-quiz-schema.html` — interactive 50-question MCQ checkpoint quiz.
