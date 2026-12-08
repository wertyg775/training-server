"""Resource sampling, worker heartbeat, and the monitoring overview."""

import tempfile
from datetime import timedelta
from pathlib import Path
from unittest.mock import Mock, patch

from django.test import TestCase
from django.utils import timezone

from backend.gpu import parse_nvidia_sample
from backend.jobs.worker import TrainingWorker
from backend.models import (
    ContainerExecution,
    Project,
    ResourceSample,
    TrainingJob,
    WorkerHeartbeat,
)
from backend.services.resources import (
    HEARTBEAT_STALE_SECONDS,
    record_heartbeat,
    sample_execution,
)

DEVICES = {
    "0": "GPU-00000000-0000-0000-0000-000000000000",
    "1": "GPU-11111111-1111-1111-1111-111111111111",
}
RUNNING = {
    "Id": "b" * 64,
    "Image": "sha256:" + "a" * 64,
    "State": {"Status": "running", "StartedAt": "2026-10-01T10:00:00Z"},
}


class MonitoringTestCase(TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        override = self.settings(
            TRAINING_WORK_ROOT=self.root / "worker",
            TRAINING_OUTPUT_ROOT=self.root / "outputs",
            DATASET_STORAGE_ROOT=self.root / "datasets",
        )
        override.enable()
        self.addCleanup(override.disable)
        self.project = Project.objects.create(
            name="Example",
            status="ready",
            storage_path=str(self.root / "snapshot"),
            resolved_commit="a" * 40,
        )

    def job(self, **fields):
        return TrainingJob.objects.create(
            project=self.project,
            entrypoint="train.py",
            requested_gpu="0",
            dockerfile="FROM python:3.13",
            dockerfile_source="project",
            **fields,
        )

    def attempt(self, job, state="running", gpu="0", started=True):
        return ContainerExecution.objects.create(
            training_job=job,
            state=state,
            assigned_gpu=DEVICES[gpu],
            container_id="b" * 64,
            image_digest="sha256:" + "a" * 64,
            output_path=str(self.root / "outputs" / str(job.pk) / "attempt"),
            started_at=timezone.now() - timedelta(seconds=90) if started else None,
        )


class ParseSampleTests(MonitoringTestCase):
    def test_parses_csv_line(self):
        self.assertEqual(
            parse_nvidia_sample("42, 2048, 24576"), (42.0, 2048.0, 24576.0)
        )
        self.assertEqual(parse_nvidia_sample(" 0 , 0 ,1024\n"), (0.0, 0.0, 1024.0))

    def test_rejects_malformed_or_out_of_range(self):
        for raw in [
            "",
            "not a number",
            "42",  # missing columns
            "42, 2048",  # missing total
            "N/A, 2048, 24576",
            "101, 2048, 24576",  # utilization above 100
            "-1, 2048, 24576",
            "42, -5, 24576",  # negative usage
            "42, 2048, 0",  # no total memory
            "42, 30000, 24576",  # used above total
            None,
        ]:
            self.assertIsNone(parse_nvidia_sample(raw), raw)


class SamplingTests(MonitoringTestCase):
    def test_stores_sample_for_running_execution(self):
        execution = self.attempt(self.job())
        executor = Mock(gpu_sample=Mock(return_value=(73.0, 8192.0, 24576.0)))
        sample = sample_execution(execution, executor)
        executor.gpu_sample.assert_called_once_with(DEVICES["0"])
        self.assertIsNotNone(sample)
        self.assertEqual(
            list(
                ResourceSample.objects.filter(execution=execution).values_list(
                    "utilization", "memory_used_mib", "memory_total_mib"
                )
            ),
            [(73.0, 8192.0, 24576.0)],
        )

    def test_invalid_sample_is_skipped_without_raising(self):
        execution = self.attempt(self.job())
        executor = Mock(gpu_sample=Mock(return_value=None))
        self.assertIsNone(sample_execution(execution, executor))
        self.assertEqual(ResourceSample.objects.count(), 0)
        executor.gpu_sample = Mock(side_effect=OSError("nvidia-smi gone"))
        self.assertIsNone(sample_execution(execution, executor))  # side channel

    def test_series_is_capped_and_keeps_newest(self):
        execution = self.attempt(self.job())
        executor = Mock(gpu_sample=Mock(return_value=(10.0, 100.0, 24000.0)))
        with patch("backend.services.resources.MAX_SAMPLES_PER_EXECUTION", 3):
            for index in range(5):
                executor.gpu_sample.return_value = (index * 10.0, 100.0, 24000.0)
                sample_execution(execution, executor)
        self.assertEqual(ResourceSample.objects.count(), 3)
        self.assertEqual(
            list(
                ResourceSample.objects.order_by("sampled_at", "id").values_list(
                    "utilization", flat=True
                )
            ),
            [20.0, 30.0, 40.0],
        )


class HeartbeatTests(MonitoringTestCase):
    def test_heartbeat_is_a_singleton_upsert(self):
        record_heartbeat([DEVICES["0"]])
        record_heartbeat([DEVICES["0"]])
        heartbeat = WorkerHeartbeat.objects.get(pk=WorkerHeartbeat.HEARTBEAT_ID)
        self.assertEqual(WorkerHeartbeat.objects.count(), 1)
        self.assertEqual(heartbeat.gpus, [DEVICES["0"]])
        self.assertGreaterEqual(
            heartbeat.last_seen, timezone.now() - timedelta(seconds=5)
        )

    def test_heartbeat_failure_never_raises(self):
        with patch(
            "backend.services.resources.WorkerHeartbeat.objects.update_or_create",
            side_effect=OSError("database gone"),
        ):
            record_heartbeat([DEVICES["0"]])  # must not raise

    def test_staleness_threshold(self):
        record_heartbeat([DEVICES["0"]])
        WorkerHeartbeat.objects.update(
            last_seen=timezone.now() - timedelta(seconds=HEARTBEAT_STALE_SECONDS + 1)
        )
        overview = self.client.get("/api/monitoring/overview").json()
        self.assertTrue(overview["worker"]["stale"])
        WorkerHeartbeat.objects.update(last_seen=timezone.now())
        overview = self.client.get("/api/monitoring/overview").json()
        self.assertFalse(overview["worker"]["stale"])


class OverviewAPITests(MonitoringTestCase):
    def overview(self):
        return self.client.get("/api/monitoring/overview")

    def test_busy_gpu_reports_current_job_and_samples(self):
        job = self.job(arguments=["--epochs", "2"], status="running")
        execution = self.attempt(job)
        for index in range(3):
            ResourceSample.objects.create(
                execution=execution,
                utilization=10.0 * (index + 1),
                memory_used_mib=1024.0 * (index + 1),
                memory_total_mib=24576.0,
                sampled_at=timezone.now() - timedelta(seconds=60 - index * 20),
            )
        record_heartbeat([DEVICES["0"]])
        response = self.overview()
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["queue_depth"], 0)
        self.assertFalse(body["worker"]["stale"])
        self.assertEqual(len(body["gpus"]), 1)
        gpu = body["gpus"][0]
        self.assertEqual(gpu["id"], DEVICES["0"])
        self.assertTrue(gpu["busy"])
        self.assertEqual(gpu["utilization"], 30.0)
        self.assertEqual(gpu["memory_used_mib"], 3072.0)
        self.assertEqual(len(gpu["samples"]), 3)
        self.assertEqual(gpu["samples"][0]["utilization"], 10.0)
        current = gpu["current_job"]
        self.assertEqual(current["id"], str(job.pk))
        self.assertEqual(current["execution_id"], str(execution.pk))
        self.assertEqual(current["project_name"], "Example")
        self.assertEqual(current["entrypoint"], "train.py")

    def test_free_gpu_and_queue_positions(self):
        queued = [self.job(), self.job()]
        record_heartbeat([DEVICES["0"], DEVICES["1"]])
        body = self.overview().json()
        self.assertEqual(body["queue_depth"], 2)
        self.assertEqual([entry["position"] for entry in body["queue"]], [1, 2])
        self.assertEqual(
            [entry["id"] for entry in body["queue"]],
            [str(queued[0].pk), str(queued[1].pk)],
        )
        self.assertGreaterEqual(body["queue"][0]["waited_seconds"], 0.0)
        gpu_zero = next(gpu for gpu in body["gpus"] if gpu["id"] == DEVICES["0"])
        self.assertFalse(gpu_zero["busy"])
        self.assertIsNone(gpu_zero["current_job"])
        self.assertIsNone(gpu_zero["utilization"])
        self.assertEqual(gpu_zero["samples"], [])

    def test_without_heartbeat_worker_is_stale_and_gpus_fall_back(self):
        body = self.overview().json()
        self.assertTrue(body["worker"]["stale"])
        self.assertIsNone(body["worker"]["last_seen"])
        with self.settings(TRAINING_GPUS=["0"]):
            body = self.overview().json()
        self.assertEqual([gpu["id"] for gpu in body["gpus"]], ["0"])

    def test_finished_execution_releases_the_gpu(self):
        job = self.job(status="finished", finished_at=timezone.now())
        self.attempt(job, state="succeeded")
        record_heartbeat([DEVICES["0"]])
        body = self.overview().json()
        self.assertFalse(body["gpus"][0]["busy"])


class WorkerTickTests(MonitoringTestCase):
    def test_tick_records_heartbeat_and_samples_running_executions(self):
        self.attempt(self.job())
        executor = Mock(
            gpu_devices=lambda: DEVICES,
            inspect=lambda container: RUNNING,
            gpu_sample=Mock(return_value=(55.0, 4096.0, 24576.0)),
        )
        worker = TrainingWorker(["0"], executor=executor)
        worker.tick()
        heartbeat = WorkerHeartbeat.objects.get(pk=WorkerHeartbeat.HEARTBEAT_ID)
        self.assertEqual(heartbeat.gpus, [DEVICES["0"]])
        self.assertEqual(
            list(ResourceSample.objects.values_list("utilization", flat=True)), [55.0]
        )
        executor.gpu_sample.assert_called_once_with(DEVICES["0"])

    def test_tick_swallows_sampling_failures(self):
        self.attempt(self.job())
        executor = Mock(
            gpu_devices=lambda: DEVICES,
            inspect=lambda container: RUNNING,
            gpu_sample=Mock(side_effect=OSError("nvidia-smi unavailable")),
        )
        worker = TrainingWorker(["0"], executor=executor)
        worker.tick()  # must not raise
        self.assertEqual(ResourceSample.objects.count(), 0)
        self.assertTrue(
            WorkerHeartbeat.objects.filter(pk=WorkerHeartbeat.HEARTBEAT_ID).exists()
        )
