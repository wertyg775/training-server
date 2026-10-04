"""Poll queued training jobs and manage builds, execution, and dataset expiry."""

import logging
import signal
import subprocess
import threading
from contextlib import contextmanager
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError, close_old_connections

from backend.jobs.locking import file_lock
from backend.jobs.worker import TrainingWorker

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = __doc__

    def add_arguments(self, parser):
        parser.add_argument(
            "--gpus",
            nargs="+",
            default=settings.TRAINING_GPUS,
            help="GPU indexes or full UUIDs managed on this host (default: TRAINING_GPUS or 0)",
        )
        parser.add_argument("--poll-interval", type=float, default=20)
        parser.add_argument(
            "--once",
            action="store_true",
            help="Perform one recovery/queue sweep, then exit",
        )

    def handle(self, *args, **options):
        if options["poll_interval"] <= 0 or settings.TRAINING_BUILD_TIMEOUT <= 0:
            raise CommandError("Poll interval and build timeout must be positive.")
        with self._worker_lock():
            worker = self._build_worker(options["gpus"])
            stop = self._stop_event()
            self.stdout.write("Training worker started. Polling the database queue.")
            self._sweep(
                worker,
                stop,
                once=options["once"],
                poll_interval=options["poll_interval"],
            )
            self.stdout.write(
                "Worker stopped; saved attempts will be recovered on its next start."
            )

    @contextmanager
    def _worker_lock(self):
        with file_lock(
            Path(settings.TRAINING_WORK_ROOT).resolve() / "worker.lock"
        ) as acquired:
            if not acquired:
                raise CommandError(
                    "A training worker is already running for this work directory."
                )
            yield

    def _build_worker(self, gpus):
        try:
            return TrainingWorker(gpus)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            raise CommandError(str(exc)) from exc

    def _stop_event(self):
        """Return an event set when SIGINT/SIGTERM is received."""
        stop = threading.Event()
        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, lambda *_: stop.set())
        return stop

    def _sweep(self, worker, stop, *, once, poll_interval):
        while not stop.is_set():
            try:
                worker.tick(stop=stop)
            except DatabaseError:
                close_old_connections()
                logger.exception(
                    "Database unavailable; retrying after the poll interval"
                )
            if once:
                break
            stop.wait(poll_interval)
