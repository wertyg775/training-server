"""GPU vendor backends: device discovery, usage sampling, and container access.

The rest of the codebase only sees the `GpuBackend` interface. Each backend
reports devices as `{index: "GPU-<hex id>"}` so reservations, models and the
API stay vendor-neutral. A worker uses exactly one backend; choose it with
`TRAINING_GPU_VENDOR` (auto, nvidia or amd).
"""

import os
import re
import subprocess
from pathlib import Path

GPU_ID = r"GPU-[a-fA-F0-9-]+"
GPU_REFERENCE = rf"(?:[0-9]+|{GPU_ID})"


def validated_sample(utilization, used_mib, total_mib):
    """Return the reading as floats, or None when it is out of range."""
    try:
        sample = float(utilization), float(used_mib), float(total_mib)
    except (TypeError, ValueError):
        return None

    utilization, used, total = sample
    if not 0 <= utilization <= 100 or used < 0 or not 0 < total or used > total:
        return None
    return sample


class GpuBackend:
    """Vendor-specific GPU operations used by the executor and the worker."""

    name = ""

    def devices(self) -> dict[str, str]:
        """Return host GPUs as `{index: stable id}`."""
        raise NotImplementedError

    def sample(self, gpu: str):
        """Return `(utilization %, used MiB, total MiB)`, or None if unreadable."""
        raise NotImplementedError

    def docker_args(self, gpu: str) -> list[str]:
        """Return `docker create/run` flags exposing exactly this one GPU."""
        raise NotImplementedError


class NvidiaBackend(GpuBackend):
    """NVIDIA GPUs through nvidia-smi and the NVIDIA container toolkit."""

    name = "nvidia"

    @staticmethod
    def _query(*args):
        return subprocess.run(
            ["nvidia-smi", *args, "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout

    def devices(self):
        devices = {}
        for line in self._query("--query-gpu=index,uuid").splitlines():
            index, separator, identifier = line.partition(",")
            index, identifier = index.strip(), identifier.strip()
            if (
                not separator
                or not index.isdigit()
                or not re.fullmatch(GPU_ID, identifier)
            ):
                raise ValueError("Could not read GPU identities from nvidia-smi.")
            devices[index] = identifier

        if not devices:
            raise ValueError("No NVIDIA GPUs are available.")
        return devices

    def sample(self, gpu):
        raw = self._query(
            "--query-gpu=utilization.gpu,memory.used,memory.total", "-i", gpu
        )
        return parse_nvidia_sample(raw)

    def docker_args(self, gpu):
        return ["--gpus", "device=" + gpu]


def parse_nvidia_sample(raw):
    """Parse an `utilization, used, total` nvidia-smi CSV line."""
    if not isinstance(raw, str) or not raw.strip():
        return None

    parts = raw.strip().splitlines()[-1].split(",")
    if len(parts) != 3:
        return None
    return validated_sample(*(part.strip() for part in parts))


class AmdBackend(GpuBackend):
    """AMD GPUs through amdgpu sysfs and ROCm device nodes.

    Reads sysfs rather than amd-smi: it needs no extra tooling or group
    membership and is stable to parse. Indexes follow PCI bus order, which
    matches amd-smi and ROCm's device order. A container gets /dev/kfd plus
    only its GPU's render node, so ROCm inside it sees that single GPU.
    """

    name = "amd"

    def __init__(self, sysfs="/sys", dev="/dev"):
        self.sysfs = Path(sysfs)
        self.dev = Path(dev)

    def _cards(self):
        """Return `{stable id: device info}` for amdgpu cards in PCI order."""
        cards = []
        for card in (self.sysfs / "class" / "drm").glob("card*"):
            device = card / "device"
            if (
                not re.fullmatch(r"card[0-9]+", card.name)
                or not (device / "mem_info_vram_total").is_file()
                or (device / "driver").resolve().name != "amdgpu"
            ):
                continue

            render = sorted(p.name for p in (device / "drm").glob("renderD*"))
            if not render:
                continue

            bdf = device.resolve().name
            unique = _read(device / "unique_id")
            if not re.fullmatch(r"[a-fA-F0-9]+", unique):
                unique = re.sub(r"[^a-fA-F0-9]", "-", bdf)
            cards.append((bdf, "GPU-" + unique.lower(), device, render[0]))

        return {
            identifier: {"index": str(index), "device": device, "render": render}
            for index, (_, identifier, device, render) in enumerate(sorted(cards))
        }

    def _card(self, gpu):
        for identifier, card in self._cards().items():
            if gpu in (identifier, card["index"]):
                return card
        raise ValueError(f"AMD GPU {gpu} is not available on this host.")

    def devices(self):
        devices = {
            card["index"]: identifier for identifier, card in self._cards().items()
        }
        if not devices:
            raise ValueError("No AMD GPUs are available.")
        return devices

    def sample(self, gpu):
        device = self._card(gpu)["device"]
        mib = 1024**2
        try:
            return validated_sample(
                _read(device / "gpu_busy_percent"),
                int(_read(device / "mem_info_vram_used")) / mib,
                int(_read(device / "mem_info_vram_total")) / mib,
            )
        except ValueError:
            return None

    def docker_args(self, gpu):
        kfd = self.dev / "kfd"
        render = self.dev / "dri" / self._card(gpu)["render"]
        args = ["--device", str(kfd), "--device", str(render)]
        # Containers run as the host uid, so grant the device nodes' owning
        # groups (render/video) by numeric gid; the image may lack the names.
        for gid in sorted({os.stat(kfd).st_gid, os.stat(render).st_gid}):
            args += ["--group-add", str(gid)]
        return args


def _read(path):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return ""


def nvidia_driver_has_gpus(proc="/proc"):
    """True when the NVIDIA kernel driver is loaded and lists at least one GPU.

    Checks the driver rather than nvidia-smi on PATH: nvidia-utils can be
    installed on a host with no NVIDIA card or driver.
    """
    gpus = Path(proc) / "driver" / "nvidia" / "gpus"
    return gpus.is_dir() and any(gpus.iterdir())


BACKENDS = {"nvidia": NvidiaBackend, "amd": AmdBackend}


def detect_backend(vendor=None) -> GpuBackend:
    """Return the configured GPU backend, auto-detecting the host's vendor."""
    if vendor is None:
        from django.conf import settings

        vendor = getattr(settings, "TRAINING_GPU_VENDOR", "auto")

    vendor = (vendor or "auto").strip().lower()
    if vendor in BACKENDS:
        return BACKENDS[vendor]()
    if vendor != "auto":
        raise ValueError(
            f"Unknown TRAINING_GPU_VENDOR {vendor!r}; use auto, nvidia or amd."
        )

    amd = AmdBackend()
    found = [
        name
        for name, present in [
            ("nvidia", nvidia_driver_has_gpus()),
            ("amd", bool(amd._cards())),
        ]
        if present
    ]

    if len(found) > 1:
        raise ValueError("Both NVIDIA and AMD GPUs found; set TRAINING_GPU_VENDOR.")
    if not found:
        raise ValueError("No NVIDIA or AMD GPUs found on this host.")
    return amd if found == ["amd"] else NvidiaBackend()
