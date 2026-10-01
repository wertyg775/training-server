"""Long-running CUDA workload with rich per-epoch metrics, for monitoring tests.

Unlike examples/smoke-training (a quick 3-epoch smoke run), this script runs
long enough — 120 epochs with a pause between epochs by default (~7 minutes) —
to watch the live run dashboard, metric ingestion, and the streaming log
console while the ContainerExecution is still running.

Emitted every epoch:
- One JSON line on stdout (best-effort stdout channel).
- One JSON line appended to $GPU_JOB_OUTPUT_DIR/metrics.jsonl (primary channel)
  with five series: loss, accuracy, val_loss, lr, grad_norm.
- A human-readable progress line on stdout for the log console.
- An atomic checkpoint.pt write, so output artifacts update live as well.
"""

import argparse
import json
import math
import os
import time
from pathlib import Path

import torch
from torch import nn


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--output", type=Path, default=os.environ.get("GPU_JOB_OUTPUT_DIR")
    )
    parser.add_argument("--epochs", type=int, default=120)
    parser.add_argument("--pause", type=float, default=3.0)
    args = parser.parse_args()
    if args.epochs < 1 or args.pause < 0:
        parser.error("epochs must be positive and pause must be nonnegative")
    if args.output is None:
        parser.error("Pass --output or submit through the training server")
    args.output.mkdir(parents=True, exist_ok=True)
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA is required; CPU fallback is disabled")

    torch.set_num_threads(2)
    torch.manual_seed(42)
    device = torch.device("cuda:0")
    print(
        f"device={torch.cuda.get_device_name(0)} torch={torch.__version__}", flush=True
    )
    generator = torch.Generator().manual_seed(42)
    features = torch.randn(4096, 64, generator=generator)
    teacher = torch.randn(64, 4, generator=generator)
    labels = (features @ teacher).argmax(dim=1)
    noise = torch.randn(4096, 64, generator=generator) * 0.25
    x, y = (features + noise).to(device), labels.to(device)
    (x_train, y_train), (x_val, y_val) = (x[:3072], y[:3072]), (x[3072:], y[3072:])
    model = nn.Sequential(nn.Linear(64, 128), nn.ReLU(), nn.Linear(128, 4)).to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=0.003)
    scheduler = torch.optim.lr_scheduler.ExponentialLR(optimizer, gamma=0.97)
    loss_fn = nn.CrossEntropyLoss()
    metrics_path = args.output / "metrics.jsonl"

    for epoch in range(1, args.epochs + 1):
        model.train()
        grad_norm_sq = 0.0
        total_loss = 0.0
        for start in range(0, len(x_train), 128):
            optimizer.zero_grad(set_to_none=True)
            loss = loss_fn(
                model(x_train[start : start + 128]), y_train[start : start + 128]
            )
            if not torch.isfinite(loss).item():
                raise RuntimeError(f"Non-finite loss at epoch {epoch}")
            loss.backward()
            grad_norm_sq += sum(
                p.grad.norm().item() ** 2
                for p in model.parameters()
                if p.grad is not None
            )
            optimizer.step()
            total_loss += loss.item()
        model.eval()
        with torch.no_grad():
            accuracy = (model(x_train).argmax(dim=1) == y_train).float().mean().item()
            val_loss = loss_fn(model(x_val), y_val).item()
            val_accuracy = (model(x_val).argmax(dim=1) == y_val).float().mean().item()
        metrics = {
            "epoch": epoch,
            "step": epoch * 24,
            "loss": total_loss / 24,
            "accuracy": accuracy,
            "val_loss": val_loss,
            "val_accuracy": val_accuracy,
            "lr": scheduler.get_last_lr()[0],
            "grad_norm": math.sqrt(grad_norm_sq / 24),
        }
        print(
            f"epoch {epoch}/{args.epochs} loss={metrics['loss']:.4f} "
            f"val_loss={metrics['val_loss']:.4f} acc={metrics['accuracy']:.4f}",
            flush=True,
        )
        print(json.dumps(metrics), flush=True)
        with metrics_path.open("a") as handle:
            handle.write(json.dumps(metrics) + "\n")
        checkpoint = {
            "epoch": epoch,
            "model": model.state_dict(),
            "optimizer": optimizer.state_dict(),
            "metrics": metrics,
        }
        temporary = args.output / "checkpoint.pt.tmp"
        torch.save(checkpoint, temporary)
        temporary.replace(args.output / "checkpoint.pt")
        scheduler.step()
        time.sleep(args.pause)

    print(
        f"COMPLETED epochs={args.epochs} checkpoint={args.output / 'checkpoint.pt'}",
        flush=True,
    )


if __name__ == "__main__":
    main()
