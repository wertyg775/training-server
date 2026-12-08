"""GPU vendor backends: AMD sysfs discovery/sampling, device flags, detection."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.docker_executor import DockerExecutor
from backend.gpu import (
    AmdBackend,
    NvidiaBackend,
    detect_backend,
    nvidia_driver_has_gpus,
    validated_sample,
)


def fake_amd_card(
    sysfs, card, bdf, render, *, unique_id="", busy="37", used=2, total=16
):
    """Lay out one amdgpu card the way /sys/class/drm presents it."""
    device = sysfs / "devices" / bdf
    (device / "drm" / render).mkdir(parents=True)
    driver = sysfs / "bus" / "pci" / "drivers" / "amdgpu"
    driver.mkdir(parents=True, exist_ok=True)
    (device / "driver").symlink_to(driver)
    (device / "gpu_busy_percent").write_text(busy + "\n")
    (device / "mem_info_vram_used").write_text(f"{used * 1024**3}\n")
    (device / "mem_info_vram_total").write_text(f"{total * 1024**3}\n")
    if unique_id:
        (device / "unique_id").write_text(unique_id + "\n")

    drm = sysfs / "class" / "drm"
    drm.mkdir(parents=True, exist_ok=True)
    (drm / card).mkdir()
    (drm / card / "device").symlink_to(device)
    # Connector entries share the card prefix and must be ignored.
    (drm / f"{card}-DP-1").mkdir()


class AmdBackendTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.sysfs = self.root / "sys"
        self.dev = self.root / "dev"
        (self.dev / "dri").mkdir(parents=True)
        for node in ["kfd", "dri/renderD128", "dri/renderD129"]:
            (self.dev / node).touch()
        # Enumeration order is deliberately not PCI order.
        fake_amd_card(self.sysfs, "card2", "0000:2d:00.0", "renderD129", busy="90")
        fake_amd_card(
            self.sysfs,
            "card1",
            "0000:06:00.0",
            "renderD128",
            unique_id="6CD65941732c7311",
        )
        self.backend = AmdBackend(sysfs=self.sysfs, dev=self.dev)

    def tearDown(self):
        import shutil

        shutil.rmtree(self.root)

    def test_devices_follow_pci_order_with_stable_ids(self):
        self.assertEqual(
            self.backend.devices(),
            {"0": "GPU-6cd65941732c7311", "1": "GPU-0000-2d-00-0"},
        )

    def test_sample_reads_sysfs_in_mib(self):
        self.assertEqual(
            self.backend.sample("GPU-0000-2d-00-0"), (90.0, 2048.0, 16384.0)
        )
        self.assertEqual(self.backend.sample("0"), (37.0, 2048.0, 16384.0))

    def test_unreadable_sample_is_none(self):
        busy = self.sysfs / "devices" / "0000:2d:00.0" / "gpu_busy_percent"
        busy.write_text("garbage")
        self.assertIsNone(self.backend.sample("1"))

    def test_docker_args_expose_only_the_selected_render_node(self):
        args = self.backend.docker_args("GPU-6cd65941732c7311")
        self.assertEqual(
            args[:4],
            [
                "--device",
                str(self.dev / "kfd"),
                "--device",
                str(self.dev / "dri/renderD128"),
            ],
        )
        self.assertNotIn(str(self.dev / "dri/renderD129"), args)
        self.assertEqual(args[4:], ["--group-add", str(os.getgid())])

    def test_unknown_gpu_is_rejected(self):
        with self.assertRaises(ValueError):
            self.backend.docker_args("GPU-ffff")

    def test_no_cards_is_an_error(self):
        with self.assertRaises(ValueError):
            AmdBackend(sysfs=self.root / "empty", dev=self.dev).devices()

    def test_executor_create_uses_backend_device_flags(self):
        with tempfile.TemporaryDirectory() as output, patch("subprocess.run") as run:
            run.return_value.stdout = "a" * 64
            DockerExecutor(self.backend).create(
                "job-" + "b" * 32, "training:test", Path(output), ["python"], "1"
            )
            argv = run.call_args.args[0]
            self.assertIn(str(self.dev / "dri/renderD129"), argv)
            self.assertNotIn("--gpus", argv)


class SampleValidationTests(unittest.TestCase):
    def test_range_checks(self):
        self.assertEqual(validated_sample("5", 1, 2), (5.0, 1.0, 2.0))
        for bad in [
            (101, 1, 2),
            (-1, 1, 2),
            (5, 3, 2),
            (5, 1, 0),
            ("N/A", 1, 2),
            (None, 1, 2),
        ]:
            self.assertIsNone(validated_sample(*bad), bad)


class DetectBackendTests(unittest.TestCase):
    def test_explicit_vendor(self):
        self.assertIsInstance(detect_backend("nvidia"), NvidiaBackend)
        self.assertIsInstance(detect_backend("AMD"), AmdBackend)
        with self.assertRaises(ValueError):
            detect_backend("intel")

    def test_auto_detection(self):
        cases = [
            (True, {}, NvidiaBackend),
            (False, {"GPU-1": {}}, AmdBackend),
        ]
        for nvidia, cards, expected in cases:
            with (
                patch("backend.gpu.nvidia_driver_has_gpus", return_value=nvidia),
                patch.object(AmdBackend, "_cards", return_value=cards),
            ):
                self.assertIsInstance(detect_backend("auto"), expected)

        for nvidia, cards in [(True, {"GPU-1": {}}), (False, {})]:
            with (
                patch("backend.gpu.nvidia_driver_has_gpus", return_value=nvidia),
                patch.object(AmdBackend, "_cards", return_value=cards),
                self.assertRaises(ValueError),
            ):
                detect_backend("auto")


class NvidiaDriverProbeTests(unittest.TestCase):
    def test_requires_driver_listed_gpus(self):
        with tempfile.TemporaryDirectory() as proc:
            self.assertFalse(
                nvidia_driver_has_gpus(proc)
            )  # nvidia-smi alone is not enough
            gpus = Path(proc) / "driver" / "nvidia" / "gpus"
            gpus.mkdir(parents=True)
            self.assertFalse(nvidia_driver_has_gpus(proc))
            (gpus / "0000:01:00.0").mkdir()
            self.assertTrue(nvidia_driver_has_gpus(proc))
