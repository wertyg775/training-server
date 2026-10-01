"""Metric and log ingestion, progress math, and monitoring endpoints."""

import tempfile
import uuid
from datetime import timedelta
from pathlib import Path
from unittest.mock import Mock, patch

from django.test import TestCase
from django.utils import timezone

from backend.models import ContainerExecution, MetricPoint, Project, TrainingJob
from backend.services.executions import reconcile_execution, reserve_job
from backend.services.metrics import (
    epoch_total,
    ingest_metrics_file,
    job_progress,
    monitor_execution,
    refresh_logs,
    selected_execution,
)

DEVICES = {
    "0": "GPU-00000000-0000-0000-0000-000000000000",
    "1": "GPU-11111111-1111-1111-1111-111111111111",
}
IMAGE = "sha256:" + "a" * 64
RUNNING = {
    "Id": "b" * 64,
    "Image": IMAGE,
    "State": {"Status": "running", "StartedAt": timezone.now().isoformat()},
}
EXITED = {
    "Id": "b" * 64,
    "Image": IMAGE,
    "State": {
        "Status": "exited",
        "ExitCode": 0,
        "FinishedAt": timezone.now().isoformat(),
    },
}


class FakeLogSource:
    """Mimic `docker logs --timestamps --since` over a fixed message list."""

    def __init__(self, messages):
        self.messages = messages  # (docker timestamp, content) pairs

    def __call__(self, container, since=""):
        kept = [
            message
            for message in self.messages
            if not since or message[0] >= since  # docker --since is inclusive
        ]
        return "\n".join(f"{stamp} {content}" for stamp, content in kept), ""


class MetricsTestCase(TestCase):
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

    def attempt(self, job, state="running", gpu="0"):
        output = self.root / "outputs" / str(job.pk) / "attempt"
        output.mkdir(parents=True, exist_ok=True)
        return ContainerExecution.objects.create(
            training_job=job,
            state=state,
            assigned_gpu=DEVICES[gpu],
            container_id=uuid.uuid4().hex,
            image_digest=IMAGE,
            output_path=str(output),
            started_at=timezone.now() - timedelta(seconds=100),
        )

    def write_metrics(self, execution, text):
        path = Path(execution.output_path) / "metrics.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a") as handle:
            handle.write(text)


class FileIngestionTests(MetricsTestCase):
    def test_ingests_new_complete_lines_once(self):
        job = self.job(arguments=["--epochs", "3"])
        execution = self.attempt(job)
        self.write_metrics(
            execution,
            '{"epoch": 1, "step": 10, "loss": 0.5, "lr": 0.01}\n'
            '{"epoch": 2, "step": 20, "loss": 0.4}\n',
        )
        self.assertEqual(ingest_metrics_file(execution), 3)
        self.assertEqual(ingest_metrics_file(execution), 0)
        self.write_metrics(execution, '{"epoch": 3, "step": 30, "loss": 0.3}\n')
        self.assertEqual(ingest_metrics_file(execution), 1)
        self.assertEqual(
            list(
                MetricPoint.objects.filter(execution=execution, name="loss")
                .order_by("epoch")
                .values_list("value", flat=True)
            ),
            [0.5, 0.4, 0.3],
        )
        execution.refresh_from_db()
        self.assertEqual(
            execution.metrics_state["metrics_offset"],
            (Path(execution.output_path) / "metrics.jsonl").stat().st_size,
        )

    def test_partial_line_waits_for_completion(self):
        execution = self.attempt(self.job())
        self.write_metrics(execution, '{"epoch": 1, "loss": 0.5}')
        ingest_metrics_file(execution)
        self.assertEqual(MetricPoint.objects.count(), 0)
        self.write_metrics(execution, "\n")
        ingest_metrics_file(execution)
        self.assertEqual(MetricPoint.objects.count(), 1)

    def test_skips_invalid_records_and_fields(self):
        execution = self.attempt(self.job())
        self.write_metrics(
            execution,
            '{"epoch": 1.5, "step": 1, "loss": 0.5}\n'  # fractional epoch
            '{"epoch": true, "step": 1, "loss": 0.5}\n'  # boolean epoch
            '{"epoch": 1, "step": 1, "loss": "high", "ok": true, '
            '"none": null, "ratio": 2, "obj": {}, "val/loss": 1, "UP": 1}\n'
            '{"epoch": 1, "step": 1, "loss": NaN}\n',
        )
        ingest_metrics_file(execution)
        self.assertEqual(
            list(MetricPoint.objects.values_list("name", flat=True)), ["ratio"]
        )

    def test_missing_epoch_and_step_default_to_zero(self):
        execution = self.attempt(self.job())
        self.write_metrics(
            execution, '{"loss": 0.5}\n{"loss": 0.4}\n{"loss": 0.3, "epoch": 1}\n'
        )
        ingest_metrics_file(execution)
        points = MetricPoint.objects.filter(name="loss").order_by("epoch")
        self.assertEqual(
            [(point.epoch, point.step) for point in points], [(0, 0), (1, 0)]
        )
        self.assertEqual(
            [point.value for point in points],
            [0.5, 0.3],  # duplicate (0, 0) skipped
        )

    def test_replaced_shorter_file_rereads_from_start(self):
        execution = self.attempt(self.job())
        self.write_metrics(
            execution,
            '{"step": 100, "loss": 0.9, "pad": "' + "a" * 40 + '"}\n',
        )
        ingest_metrics_file(execution)
        path = Path(execution.output_path) / "metrics.jsonl"
        path.write_text('{"step": 101, "loss": 0.1}\n')  # shorter than offset
        self.assertEqual(ingest_metrics_file(execution), 1)
        self.assertEqual(
            list(MetricPoint.objects.order_by("step").values_list("value", flat=True)),
            [0.9, 0.1],
        )

    def test_series_cap_refuses_further_points(self):
        execution = self.attempt(self.job())
        for step in range(5):
            self.write_metrics(execution, f'{{"step": {step}, "loss": 0.5}}\n')
        with patch("backend.services.metrics.MAX_POINTS_PER_NAME", 3):
            self.assertEqual(ingest_metrics_file(execution), 3)
            self.assertEqual(ingest_metrics_file(execution), 0)
        self.assertEqual(MetricPoint.objects.count(), 3)


class EpochTotalTests(MetricsTestCase):
    def test_parses_epochs_argument(self):
        cases = [
            (["--epochs", "5"], 5),
            (["--epochs", "0"], None),
            (["--epochs", "-2"], None),
            (["--epochs", "x"], None),
            (["--epochs", "3.5"], None),
            (["--epochs"], None),
            ([], None),
        ]
        for arguments, expected in cases:
            self.assertEqual(epoch_total(self.job(arguments=arguments)), expected)


class LogCaptureTests(MetricsTestCase):
    def test_captures_incrementally_and_parses_stdout_json(self):
        execution = self.attempt(self.job(arguments=["--epochs", "3"]))
        source = FakeLogSource(
            [
                (
                    "2026-10-01T10:00:00.000000001Z",
                    '{"epoch": 1, "step": 1, "loss": 0.5}',
                ),
                ("2026-10-01T10:00:00.500000000Z", "epoch 1 done"),
            ]
        )
        executor = Mock(logs_since=source)
        refresh_logs(execution, executor, "c" * 64)
        self.assertIn("epoch 1 done", execution.log_tail)
        self.assertEqual(
            list(MetricPoint.objects.values_list("epoch", "step", "value")),
            [(1, 1, 0.5)],
        )
        logs = (self.root / "worker" / str(execution.pk) / "logs.txt").read_text()
        self.assertEqual(logs.count("epoch 1 done"), 1)

        source.messages.append(
            ("2026-10-01T10:00:01.000000000Z", '{"epoch": 2, "step": 2, "loss": 0.4}')
        )
        refresh_logs(execution, executor, "c" * 64)
        self.assertEqual(
            list(MetricPoint.objects.order_by("epoch").values_list("value", flat=True)),
            [0.5, 0.4],
        )
        logs = (self.root / "worker" / str(execution.pk) / "logs.txt").read_text()
        self.assertEqual(logs.count("epoch 1 done"), 1)
        self.assertEqual(logs.count('{"epoch": 2'), 1)

    def test_no_new_lines_append_nothing(self):
        execution = self.attempt(self.job())
        executor = Mock(
            logs_since=FakeLogSource([("2026-10-01T10:00:00.123456789Z", "hello")])
        )
        refresh_logs(execution, executor, "c" * 64)
        before = execution.log_tail
        refresh_logs(execution, executor, "c" * 64)  # docker --since is inclusive
        self.assertEqual(execution.log_tail, before)
        logs = (self.root / "worker" / str(execution.pk) / "logs.txt").read_text()
        self.assertEqual(logs, "hello\n")

    def test_monitor_skips_startup_checks_and_swallows_errors(self):
        check = self.job(startup_check=True)
        execution = self.attempt(check)
        executor = Mock()
        monitor_execution(execution, executor, "c" * 64)
        executor.logs_since.assert_not_called()

        real = self.attempt(self.job(), gpu="1")
        executor.logs_since.side_effect = OSError("docker gone")
        monitor_execution(real, executor, "c" * 64)  # must not raise
        self.assertEqual(MetricPoint.objects.count(), 0)


class ProgressTests(MetricsTestCase):
    def test_selected_execution_prefers_active_over_newest(self):
        job = self.job()
        newest = self.attempt(job, state="succeeded")
        active = ContainerExecution.objects.create(
            training_job=job,
            state="running",
            assigned_gpu=DEVICES["1"],
            output_path="",
        )
        self.assertEqual(selected_execution(job).pk, active.pk)
        self.assertNotEqual(selected_execution(job).pk, newest.pk)

    def test_progress_reports_epoch_elapsed_and_eta(self):
        job = self.job(arguments=["--epochs", "5"])
        execution = self.attempt(job)
        now = timezone.now()
        for index, epoch in enumerate((1, 2, 3)):
            MetricPoint.objects.create(
                execution=execution,
                name="loss",
                value=0.5 - epoch / 10,
                epoch=epoch,
                step=epoch,
                logged_at=now - timedelta(seconds=100 - index * 30),
            )
        progress = job_progress(job)
        self.assertEqual(progress["epoch_current"], 3)
        self.assertEqual(progress["epoch_total"], 5)
        self.assertGreater(progress["elapsed_seconds"], 99)
        self.assertAlmostEqual(progress["eta_seconds"], 60, delta=5)

    def test_progress_without_epochs_argument_or_points(self):
        job = self.job()
        self.attempt(job)
        progress = job_progress(job)
        self.assertEqual(
            progress,
            {
                "epoch_current": None,
                "epoch_total": None,
                "elapsed_seconds": progress["elapsed_seconds"],
                "eta_seconds": None,
            },
        )
        self.assertIsNotNone(progress["elapsed_seconds"])
        # No execution at all carries no progress payload.
        self.assertIsNone(job_progress(self.job()))
        # A claimed but not yet started execution has no elapsed time.
        pending = self.attempt(self.job(), state="building", gpu="1")
        ContainerExecution.objects.filter(pk=pending.pk).update(started_at=None)
        pending_progress = job_progress(pending.training_job)
        self.assertIsNone(pending_progress["elapsed_seconds"])
        self.assertIsNone(pending_progress["eta_seconds"])


class WorkerHookTests(MetricsTestCase):
    def running_executor(self, source):
        return Mock(
            gpu_devices=lambda: DEVICES,
            inspect=lambda container: RUNNING,
            logs_since=source,
        )

    def test_reconcile_ingests_metrics_and_logs_while_running(self):
        job = self.job(arguments=["--epochs", "2"])
        attempt = reserve_job(job.pk, DEVICES, image=IMAGE)
        self.write_metrics(attempt, '{"epoch": 1, "step": 1, "loss": 0.5}\n')
        executor = self.running_executor(
            FakeLogSource(
                [("2026-10-01T10:00:00.000000001Z", '{"epoch": 1, "loss": 0.6}')]
            )
        )
        reconcile_execution(attempt.pk, executor)
        attempt.refresh_from_db()
        self.assertEqual(attempt.state, "running")
        self.assertIn('{"epoch": 1, "loss": 0.6}', attempt.log_tail)
        self.assertEqual(MetricPoint.objects.count(), 2)

        # A second tick ingests only new data.
        self.write_metrics(attempt, '{"epoch": 2, "step": 2, "loss": 0.4}\n')
        executor.logs_since.messages.append(
            ("2026-10-01T10:00:01.000000000Z", "epoch 2 done")
        )
        reconcile_execution(attempt.pk, executor)
        attempt.refresh_from_db()
        self.assertEqual(
            list(
                MetricPoint.objects.filter(name="loss")
                .order_by("epoch")
                .values_list("value", flat=True)
            ),
            [0.5, 0.6, 0.4],
        )
        self.assertEqual(attempt.log_tail.count('{"epoch": 1'), 1)
        self.assertEqual(attempt.log_tail.count("epoch 2 done"), 1)

    def test_reconcile_captures_final_logs_and_metrics_on_exit(self):
        job = self.job(arguments=["--epochs", "1"])
        attempt = reserve_job(job.pk, DEVICES, image=IMAGE)
        self.write_metrics(attempt, '{"epoch": 1, "step": 1, "loss": 0.5}\n')
        executor = self.running_executor(
            FakeLogSource([("2026-10-01T10:00:00.000000001Z", "training done")])
        )
        reconcile_execution(attempt.pk, executor)
        executor.inspect = lambda container: EXITED
        executor.logs_since.messages.append(
            ("2026-10-01T10:00:02.000000000Z", '{"final": 1}')
        )
        reconcile_execution(attempt.pk, executor)
        attempt.refresh_from_db()
        job.refresh_from_db()
        self.assertEqual(attempt.state, "succeeded")
        self.assertEqual(job.status, "finished")
        self.assertTrue(attempt.log_tail.endswith('{"final": 1}\n'))
        self.assertEqual(MetricPoint.objects.count(), 2)
        self.assertTrue((self.root / "worker" / str(attempt.pk) / "logs.txt").exists())


class MonitoringAPITests(MetricsTestCase):
    def detail(self, job):
        return self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{job.pk}"
        )

    def test_detail_includes_execution_and_progress(self):
        job = self.job(arguments=["--epochs", "5"])
        execution = self.attempt(job)
        MetricPoint.objects.create(
            execution=execution,
            name="loss",
            value=0.5,
            epoch=2,
            step=20,
            logged_at=timezone.now(),
        )
        response = self.detail(job)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["active_execution_id"], str(execution.pk))
        self.assertEqual(body["execution"]["id"], str(execution.pk))
        self.assertEqual(body["execution"]["state"], "running")
        self.assertIsNone(body["execution"]["exit_code"])
        self.assertIsNotNone(body["execution"]["assigned_gpu"])
        self.assertEqual(body["progress"]["epoch_current"], 2)
        self.assertEqual(body["progress"]["epoch_total"], 5)

    def test_detail_execution_summary_carries_attempt_outcome(self):
        job = self.job(
            arguments=["--epochs", "1"], status="finished", finished_at=timezone.now()
        )
        execution = self.attempt(job, state="succeeded")
        ContainerExecution.objects.filter(pk=execution.pk).update(
            exit_code=0, finished_at=timezone.now()
        )
        body = self.detail(job).json()
        self.assertEqual(body["status"], "finished")
        self.assertEqual(body["execution"]["state"], "succeeded")
        self.assertEqual(body["execution"]["exit_code"], 0)
        self.assertIsNotNone(body["execution"]["started_at"])
        self.assertIsNotNone(body["execution"]["finished_at"])
        # A queued job with no attempt yet has no execution payload.
        empty = self.detail(self.job()).json()
        self.assertIsNone(empty["execution"])
        self.assertIsNone(empty["active_execution_id"])

    def test_metrics_endpoint_ingests_running_file_and_filters(self):
        job = self.job()
        execution = self.attempt(job)
        self.write_metrics(execution, '{"epoch": 1, "step": 1, "loss": 0.5}\n')
        self.write_metrics(execution, '{"epoch": 2, "step": 2, "loss": 0.4, "lr": 1}\n')
        response = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{job.pk}/metrics"
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual([series["name"] for series in body], ["loss", "lr"])
        self.assertEqual(len(body[0]["points"]), 2)
        self.assertEqual(body[0]["points"][0]["epoch"], 1)
        self.assertEqual(body[0]["points"][1]["value"], 0.4)

        filtered = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{job.pk}/metrics",
            {"names": "lr"},
        )
        self.assertEqual([series["name"] for series in filtered.json()], ["lr"])

        missing = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{job.pk}/metrics",
            {"execution_id": str(uuid.uuid4())},
        )
        self.assertEqual(missing.status_code, 404)
        empty = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{self.job().pk}/metrics"
        )
        self.assertEqual(empty.json(), [])

    def test_logs_endpoint_returns_recent_lines(self):
        job = self.job()
        execution = self.attempt(job)
        execution.log_tail = "\n".join(f"line {index}" for index in range(10))
        execution.save()
        response = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{job.pk}/logs"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["lines"][-1], "line 9")

        short = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/{job.pk}/logs",
            {"tail": 1},
        )
        self.assertEqual(short.json()["lines"], ["line 9"])

    def test_unknown_job_returns_404(self):
        response = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/"
            f"00000000-0000-0000-0000-000000000000/metrics"
        )
        self.assertEqual(response.status_code, 404)
        response = self.client.get(
            f"/api/projects/{self.project.pk}/training-jobs/"
            f"00000000-0000-0000-0000-000000000000/logs"
        )
        self.assertEqual(response.status_code, 404)
