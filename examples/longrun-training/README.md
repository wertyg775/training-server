# longrun-training

Example project tuned for testing the training monitoring pipeline
(`docs/MONITORING.md`, milestones M1/M2). It is the long-running counterpart of
`examples/smoke-training`: instead of 3 fast epochs it runs 120 epochs with a
3-second pause by default, so a ContainerExecution stays `running` for ~7
minutes — enough to open the run page and watch metrics, progress, ETA, and the
log stream while the job is live.

What each epoch emits (all channels the server understands):

- `$GPU_JOB_OUTPUT_DIR/metrics.jsonl` — primary channel, one JSON line with
  series `loss`, `accuracy`, `val_loss`, `val_accuracy`, `lr`, `grad_norm`
  (plus `epoch` and a `step` counter).
- stdout — the same JSON line (best-effort stdout parsing) and a human-readable
  `epoch k/N ...` progress line for the streaming log console.
- `checkpoint.pt` — atomically replaced every epoch, so output artifacts and
  the `/output` download update while the run is in flight.

The workload is a tiny MLP on synthetic data with a train/validation split;
`val_loss`/`val_accuracy` exercise per-series stat cards, and the decaying `lr`
exercises the metric grid beyond the hero chart.

Run locally inside the container: `python /app/train.py --epochs N --pause S`.
