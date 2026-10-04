# Training Monitoring & Observability

Milestone-style plan for monitoring training runs. This document is the agreed
scope; implementation happens milestone by milestone. **Milestones 1 (metric
pipeline), 2 (live run dashboard) and 3 (resource overview) are implemented**;
later milestones are not built yet.

## Goals

- Live, per-epoch visibility into a running training job: metrics (loss, val
  loss, accuracy, LR, grad norm, ...), progress, and logs.
- Works with arbitrary user PyTorch scripts: the server never assumes a print
  format, framework, or metric set.
- MiMo-style training dashboard: a run page with a hero loss curve, a grid of
  metric panels, live-updating lines with latest-value badges, and a streaming
  log console. Polling-based (no WebSockets/SSE required).
- Durable history: metrics and logs survive the run and are queryable later.

## Non-goals (for now)

- Replacing wandb/TensorBoard. The metrics contract is a tiny file protocol;
  users who already use wandb keep using it in parallel.
- Distributed training coordination, multi-node aggregation.
- Alerting before Milestone 4.

## What exists today

- Lifecycle only: job/execution states, timestamps, exit codes, build logs
  (capped at 8,000 chars), startup-check logs, post-run `/output` artifacts.
- Containers run with `--network none`, so scripts cannot call an API.
- The `/output` directory is a host bind mount (`GPU_JOB_OUTPUT_DIR=/output`),
  so the server can read files the script writes while it runs.
- `PYTHONUNBUFFERED=1` is already set, so stdout flushing is immediate.
- Total epochs are known only when the job was submitted with `--epochs N`
  (stored as `arguments`); otherwise progress is indeterminate.

## Metric ingestion contract

Since scripts run offline, metrics travel through files and stdout — never HTTP.

### Primary channel: `metrics.jsonl` in the output directory

The training script appends one JSON object per line to
`$GPU_JOB_OUTPUT_DIR/metrics.jsonl`:

```json
{"step": 12300, "epoch": 12, "loss": 0.4213, "lr": 0.0003}
{"step": 12600, "epoch": 13, "loss": 0.3987, "lr": 0.0003}
```

- One line per logged point; `epoch` optional but required for per-epoch progress.
- Keys are arbitrary; the server accepts any `name → number` pair.
  Non-numeric values (strings, objects, `null`) are skipped, not stored.
- `step` optional (defaults to 0). `timestamp` optional (ISO-8601; defaults to
  ingestion time).
- The worker tails this file from the host bind mount during each tick; no
  container access needed.

### Optional PyTorch snippet

A ~30-line, dependency-free `MetricsLogger` class users can vendor into their
project (documented next to the API docs, not shipped in the server):

```python
import json, os

class MetricsLogger:
    def __init__(self):
        out = os.environ.get("GPU_JOB_OUTPUT_DIR")
        self.path = os.path.join(out, "metrics.jsonl") if out else None

    def log(self, epoch, step=0, **metrics):
        if not self.path:
            return
        with open(self.path, "a") as f:
            f.write(json.dumps({"epoch": epoch, "step": step, **metrics}) + "\n")
```

Called once per epoch (and/or per N steps) in the training loop. Users who log
differently simply follow the JSONL schema; the server never inspects their code.

### Secondary channel: best-effort stdout parsing

Many PyTorch scripts already print epoch summaries. During log capture, any
stdout line that is *exactly one JSON object* on a single line is also parsed
with the same schema (e.g. a script that `print(json.dumps({...}))` per epoch
works with zero code changes). Non-JSON lines are never guessed at — no regex
heuristics on free-form text.

## Data model

New model `MetricPoint` (migration required):

- `execution` FK → `ContainerExecution`
- `name` (slug-ish, `^[a-z0-9_][a-z0-9_.-]{0,63}$`), numeric `value`
- `epoch` (nullable), `step` (default 0), `logged_at` (from line, else now)
- Unique constraint on `(execution, name, step)` → re-ingestion is idempotent;
  both the worker and API can ingest safely.
- Cap: at most ~10,000 points per `(execution, name)`; ingestion refuses
  beyond the cap (documented, not silent).

`ContainerExecution` gains:

- `log_tail`: text, capped at 8,000 chars, updated from `docker logs --tail`
  during the run (same pattern as `build_log`).
- `metrics_state`: ingestion bookkeeping (byte offset / last step) so tailing is
  incremental.

Full logs persist as `logs.txt` in the execution work directory (alongside
`build` artifacts), not in the database.

## Freshness model (polling)

- Worker tick (every ~20s): reconcile + ingest metrics + refresh `log_tail`.
- The run-detail API endpoints *also* run a cheap incremental ingest (tail the
  file from the stored offset, batch insert) so the dashboard sees per-epoch
  updates within its poll interval even between worker ticks. Safe because of
  the unique constraint; races degrade to no-ops.
- Frontend polls the run page every 5s while the execution is active, 15s
  otherwise; stops polling on terminal states.

## API

All new endpoints are read-only and additive:

- `GET /api/projects/{pid}/training-jobs/{jid}` — extended response with:
  - `progress`: `{epoch: {current, total?, indeterminate}, elapsed_seconds,
    eta_seconds?}` (ETA from recent epoch cadence; total epochs parsed from
    `--epochs` in `arguments` when present).
  - `active_execution_id`, plus existing status/error/validation.
- `GET /api/projects/{pid}/training-jobs/{jid}/metrics?names=loss,val_loss` —
  per-series `{name, points: [{step, epoch, value, logged_at}]}`, newest last.
- `GET /api/projects/{pid}/training-jobs/{jid}/logs?tail=200` — ordered log
  lines from `log_tail`/`logs.txt`.
- Executions list may gain a `metrics_summary` later (M4).

## Frontend: run dashboard (MiMo-style)

New Training Run detail page (reached from Training Jobs / Executions rows):

- **Hero chart**: the first numeric metric (or `loss` if present) as a large
  line chart; X axis is step (epoch ticks labeled), auto-scaling, smooth
  interpolation, latest-value badge (e.g. `loss 0.3987 ↓`), min/max markers.
- **Metric grid**: one small panel per additional series (val_loss, accuracy,
  lr, grad_norm, ...), same live behavior, shared hover crosshair.
- **Progress header**: epoch progress bar (or "epoch 12 — total unknown"),
  elapsed/ETA, GPU, project/entrypoint, status pill.
- **Log console**: streaming text console, auto-scroll with pin-to-bottom,
  follows each poll.
- Charts are hand-rolled SVG (no chart library), matching the current
  dependency-free frontend; polling loop only while a run is active.

## Milestones

### Milestone 1 — Metric pipeline (backend)

1. `MetricPoint` model + migration; `log_tail`/`metrics_state` on execution.
2. Ingestion service: incremental tail of `metrics.jsonl` + best-effort stdout
   JSON lines; idempotent batch insert; caps enforced.
3. Worker tick: ingest + refresh `log_tail` + write `logs.txt`; final capture
   when an execution exits.
4. API: extended job detail (progress, active execution), `/metrics`, `/logs`;
   `/metrics` also runs a cheap incremental ingest of the metrics file.
5. Docs: JSONL contract + PyTorch snippet in README; seed example `uv-training`
   extended to write `metrics.jsonl` per epoch.
6. Tests: ingestion (offsets, idempotency, caps, non-numeric skip), progress
   math, log capture, endpoints, worker hooks.

**Acceptance**: a running job whose script appends one metrics line per epoch
produces queryable `MetricPoint` rows within one worker tick (or one API poll);
`/metrics`, `/logs` and the extended detail endpoint return per-epoch data;
re-ingestion never duplicates points.

### Milestone 2 — Live run dashboard (frontend)

1. Training Run detail page (from Training Jobs / Executions rows): hero chart
   for the primary metric, metric grid, progress header, streaming log console.
2. Hand-rolled SVG charts, shared hover crosshair, latest-value badges.
3. Polling: 5s while running, 15s otherwise, stops on terminal states.
4. Frontend tests for polling behavior, chart data handling, log console.

**Acceptance**: submit a training job whose script appends one metrics line per
epoch; watch the run page update per epoch without refresh; after completion,
metrics and logs are still viewable.

### Milestone 3 — Resource overview (single GPU) — implemented

Scope note: the server currently assumes exactly one GPU, so this milestone is
a single-GPU resource overview — no multi-GPU allocation map. If multi-GPU
support lands later, the overview generalizes to a card per GPU.

1. GPU utilization/memory sampling for the active execution (`nvidia-smi` /
   `docker stats` during worker tick), capped time series, same chart grid.
2. Worker heartbeat record + `GET /api/monitoring/overview`: single-GPU state —
   utilization/memory, free/busy, which job is using it, queue depth, last-seen
   worker.
3. Monitoring page: one GPU card (utilization, memory, current job) + queue
   panel; auto-refresh lists on Jobs and Executions pages.
4. Tests for sampling parsing, overview endpoint, heartbeat staleness.

**Acceptance**: the overview page shows the GPU's utilization and which job is
using it; a queued job's depth position is visible.

### Milestone 4 — Timeline, comparison, alerts

1. `JobEvent` model recording every state transition (job + execution level);
   timeline API + vertical timeline UI on the run page.
2. Run comparison: overlay metric curves from multiple executions of the same
   job (retry vs original) with color legend — multi-run chart like MiMo's
   published training curves.
3. Alert rules (failed run, stalled progress, GPU OOM signature, dataset
   expiring) evaluated on worker tick; generic JSON webhook notification
   (Discord-compatible payload).
4. Alert delivery log + tests.

**Acceptance**: a failed run notifies the configured webhook within one tick;
two executions of a job can be compared on one chart.

## Retention and caps

- Metric points live in the database (small, indexed by execution+name+step);
  they outlive dataset expiry (metadata retention pattern, like datasets).
- `log_tail` capped 8,000 chars in DB; full `logs.txt` and `metrics.jsonl`
  remain in the execution's output/`work` directories and are downloadable
  with existing Outputs tooling.
- Startup checks keep discarding output; metric ingestion only applies to real
  training executions. Metrics are hidden for checks.

## Decisions already made

- Polling only (no SSE/WebSocket) — simplicity.
- File protocol (JSONL) is the primary contract; stdout JSON is a convenience.
- Hand-rolled SVG charts, no frontend dependencies.
- PyTorch assumed, but the contract is framework-agnostic on purpose.

## Open questions (for later milestones)

- Metric downsampling strategy if runs exceed the 10k-point cap (decimation vs
  bucketing) — decide when real workloads hit it.
- Whether Executions list should inline sparklines (nice-to-have, M4).
- Alert webhook retry policy (M4).
