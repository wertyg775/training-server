import React, { useEffect, useState } from 'react';
import { getMonitoringOverview } from '../lib/api.js';
import LineChart from '../components/LineChart.jsx';
import { FAST_POLL_MS, SLOW_POLL_MS, startPolling } from '../lib/polling.js';
import {
  formatMib,
  gpuLabel,
  memoryPercent,
  memoryPoints,
  utilizationPoints,
  waitedLabel,
  workerOnline,
} from '../lib/overview-data.js';
import { timeAgo } from '../lib/format.js';
import { AppHeader, AppNav } from '../components/Shell.jsx';
import '../../styles.css';

function WorkerCard({ worker }) {
  const online = workerOnline(worker);

  return (
    <section className="card monitoring-worker" aria-label="Worker status">
      <h2 className="card-title">Worker</h2>
      <div className="run-progress-top">
        <span className={`status-pill ${online ? 'status-running' : 'status-failed'}`}>
          {online ? 'Online' : 'Offline'}
        </span>
        <span className="run-progress-line">
          {worker?.last_seen
            ? `Last seen ${timeAgo(worker.last_seen)}`
            : 'No heartbeat recorded yet'}
        </span>
      </div>
    </section>
  );
}

function GpuCard({ gpu, onNavigate }) {
  const job = gpu.current_job;
  const memPercent = memoryPercent(gpu.memory_used_mib, gpu.memory_total_mib);

  return (
    <section className="card monitoring-gpu" aria-label="GPU overview">
      <div className="run-progress-top">
        <h2 className="card-title">{gpuLabel(gpu.id)}</h2>
        <span className={`status-pill ${gpu.busy ? 'status-running' : ''}`}>
          {gpu.busy ? 'Busy' : 'Free'}
        </span>
      </div>

      {job ? (
        <div className="monitoring-current-job">
          <button
            type="button"
            className="monitoring-job-link"
            onClick={() => onNavigate('training-run', { projectId: job.project_id, jobId: job.id })}
          >
            <span title={job.entrypoint}>{job.entrypoint}</span>
            <span title={job.project_name}>{job.project_name}</span>
          </button>
          <span className="run-progress-line">
            {job.started_at ? `Started ${timeAgo(job.started_at)}` : 'Starting…'}
          </span>
        </div>
      ) : (
        <p className="run-progress-line">No active training job.</p>
      )}

      <div className="monitoring-gpu-stats">
        <div className="run-stat">
          <h3 className="run-stat-name">Utilization</h3>
          <div className="run-stat-final">
            {gpu.utilization != null ? `${Math.round(gpu.utilization)}%` : '-'}
          </div>
          <div className="run-stat-meta">{gpu.samples.length} recent samples</div>
        </div>

        <div className="run-stat">
          <h3 className="run-stat-name">Memory</h3>
          <div className="run-stat-final">{formatMib(gpu.memory_used_mib)}</div>
          <div className="run-stat-meta">
            of {formatMib(gpu.memory_total_mib)}
            {memPercent != null ? ` (${memPercent}%)` : ''}
          </div>
          <div
            className="run-progress-bar"
            role="progressbar"
            aria-label="GPU memory used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={memPercent ?? undefined}
          >
            <div
              className="run-progress-fill"
              style={memPercent != null ? { width: `${memPercent}%` } : undefined}
            />
          </div>
        </div>
      </div>

      <div className="monitoring-charts">
        <LineChart name="Utilization (%)" points={utilizationPoints(gpu.samples)} height={150} />
        <LineChart name="Memory used" points={memoryPoints(gpu.samples)} height={150} />
      </div>
    </section>
  );
}

function QueuePanel({ queue, onNavigate }) {
  return (
    <section className="card monitoring-queue" aria-label="Job queue">
      <h2 className="card-title">
        Queue{queue.length ? <span className="card-count">{queue.length} waiting</span> : null}
      </h2>
      {queue.length === 0 ? (
        <p className="run-progress-line">The queue is empty.</p>
      ) : (
        <table className="projects-table">
          <thead>
            <tr>
              <th>Position</th>
              <th>Project</th>
              <th>Entrypoint</th>
              <th>GPU</th>
              <th>Waiting</th>
            </tr>
          </thead>

          <tbody>
            {queue.map((entry) => (
              <tr
                key={entry.id}
                className="project-row"
                onClick={() =>
                  onNavigate('training-run', { projectId: entry.project_id, jobId: entry.id })
                }
              >
                <td>#{entry.position}</td>
                <td className="name" title={entry.project_name}>
                  {entry.project_name}
                </td>
                <td className="repo" title={entry.entrypoint}>
                  {entry.entrypoint}
                </td>
                <td>{entry.requested_gpu}</td>
                <td title={entry.created_at}>{waitedLabel(entry.waited_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export default function MonitoringPage({ onNavigate }) {
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const handle = startPolling(async (signal) => {
      try {
        const data = await getMonitoringOverview(signal);
        setOverview(data);
        setError('');
        return FAST_POLL_MS;
      } catch (failure) {
        if (signal.aborted) return null;
        setError(failure.message);
        return SLOW_POLL_MS;
      }
    }, controller.signal);

    return () => {
      handle.stop();
      controller.abort();
    };
  }, [attempt]);

  return (
    <>
      <AppHeader />
      <div className="layout">
        <AppNav active="monitoring" onNavigate={onNavigate} />

        <div className="content">
          <main className="dashboard">
            <div className="page-head">
              <h1>Monitoring</h1>
            </div>

            {error && (
              <div role="alert" className="run-error">
                {error}{' '}
                <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                  Retry
                </button>
              </div>
            )}

            {!overview && !error && (
              <div className="card" role="status">
                Loading monitoring overview…
              </div>
            )}

            {overview && (
              <>
                <WorkerCard worker={overview.worker} />
                {overview.gpus.map((gpu) => (
                  <GpuCard key={gpu.id} gpu={gpu} onNavigate={onNavigate} />
                ))}
                <QueuePanel queue={overview.queue} onNavigate={onNavigate} />
              </>
            )}
          </main>
        </div>
      </div>
    </>
  );
}
