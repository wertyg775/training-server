import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getTrainingJob, getTrainingLogs, getTrainingMetrics } from './api.js';
import { formatValue, primarySeriesName, seriesSummary } from './chart-data.js';
import LineChart from './LineChart.jsx';
import { ACTIVE_STATUSES, SLOW_POLL_MS, pollInterval, startPolling } from './polling.js';
import '../styles.css';

const STATUS_LABELS = {
  checked: 'Ready to submit',
  queued: 'Queued',
  building: 'Building image',
  running: 'Running',
  finished: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function formatSeconds(seconds) {
  if (seconds == null) return null;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function StatusPill({ status }) {
  return <span className={`status-pill status-${status}`}>{STATUS_LABELS[status] || status}</span>;
}

function RunHeaderMeta({ job }) {
  return (
    <span className="run-meta">
      <span title={job.entrypoint}>{job.entrypoint}</span>
      <span>GPU {job.requested_gpu}</span>
      {job.dataset?.name && <span title={job.dataset.name}>{job.dataset.name}</span>}
    </span>
  );
}

// Live view header: epoch progress bar, elapsed and ETA while the run is active.
function LiveHeader({ job, progress }) {
  const percent = progress && progress.epoch_total
    ? Math.min(100, Math.round(((progress.epoch_current || 0) / progress.epoch_total) * 100))
    : null;
  return (
    <section className="run-progress card" aria-label="Run progress">
      <div className="run-progress-top">
        <StatusPill status={job.status} />
        {job.startup_check && <span className="run-note">Startup check — metrics are not recorded</span>}
        <RunHeaderMeta job={job} />
      </div>
      {job.startup_check ? (
        <p className="run-progress-line">Environment validation: {job.environment_validation?.message || 'pending'}</p>
      ) : (
        <>
          <div className="run-progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
            <div className={percent != null ? 'run-progress-fill' : 'run-progress-fill run-progress-indeterminate'} style={percent != null ? { width: `${percent}%` } : undefined} />
          </div>
          <div className="run-progress-line">
            {progress?.epoch_current
              ? progress.epoch_total
                ? `Epoch ${progress.epoch_current} / ${progress.epoch_total} (${percent}%)`
                : `Epoch ${progress.epoch_current} — total unknown`
              : 'Waiting for the first epoch…'}
            {progress?.elapsed_seconds != null && <span> · elapsed {formatSeconds(progress.elapsed_seconds)}</span>}
            {progress?.eta_seconds != null && <span> · ETA {formatSeconds(progress.eta_seconds)}</span>}
          </div>
        </>
      )}
    </section>
  );
}

// Completed view header: final status, attempt outcome, duration and error.
function CompletedHeader({ job, execution, progress }) {
  const duration = execution?.started_at && execution?.finished_at
    ? (new Date(execution.finished_at).getTime() - new Date(execution.started_at).getTime()) / 1000
    : progress?.elapsed_seconds;
  return (
    <section className="run-progress card" aria-label="Run result">
      <div className="run-progress-top">
        <StatusPill status={job.status} />
        {job.startup_check && <span className="run-note">Startup check — metrics are not recorded</span>}
        <RunHeaderMeta job={job} />
      </div>
      <div className="run-progress-line">
        {execution?.exit_code != null && <span>Exit code {execution.exit_code}</span>}
        {duration != null && <span> · ran for {formatSeconds(duration)}</span>}
        {execution?.finished_at && <span> · finished {new Date(execution.finished_at).toLocaleString()}</span>}
        {!job.error && execution?.exit_code == null && <span>Completed.</span>}
      </div>
      {job.error && <pre className="run-error-detail">{job.error}</pre>}
    </section>
  );
}

// Completed view: one stat card per series with final/best values.
function SummaryCards({ series }) {
  const summaries = seriesSummary(series);
  return (
    <section className="run-grid" aria-label="Final metrics">
      {summaries.map((entry) => (
        <div key={entry.name} className="card run-stat">
          <h3 className="run-stat-name">{entry.name}</h3>
          <div className="run-stat-final">{formatValue(entry.final)}</div>
          <div className="run-stat-meta">final · step {entry.finalStep}</div>
          <div className="run-stat-meta">best {formatValue(entry.best)} at step {entry.bestStep}</div>
          <div className="run-stat-meta">{entry.count} points logged</div>
        </div>
      ))}
    </section>
  );
}

function LogConsole({ lines, follow }) {
  const bodyRef = useRef(null);
  const pinned = useRef(true);

  useEffect(() => {
    const body = bodyRef.current;
    if (body && pinned.current && follow) body.scrollTop = body.scrollHeight;
  }, [lines, follow]);

  function handleScroll() {
    const body = bodyRef.current;
    pinned.current = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
  }

  return (
    <section className="card run-logs" aria-label="Log console">
      <h2 className="card-title">Logs</h2>
      <pre className="log-console" ref={bodyRef} onScroll={handleScroll}>
        {lines.length ? lines.join('\n') : 'No log output captured yet.'}
      </pre>
    </section>
  );
}

export default function TrainingRunPage({ projectId, jobId, onNavigate }) {
  const [job, setJob] = useState(null);
  const [series, setSeries] = useState([]);
  const [logs, setLogs] = useState([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [hoverStep, setHoverStep] = useState(null);

  useEffect(() => {
    if (!projectId || !jobId) return undefined;
    const controller = new AbortController();
    const handle = startPolling(async (signal) => {
      try {
        const [detail, metrics, logLines] = await Promise.all([
          getTrainingJob(projectId, jobId, signal),
          getTrainingMetrics(projectId, jobId, undefined, signal),
          getTrainingLogs(projectId, jobId, 200, signal),
        ]);
        if (controller.signal.aborted) return null;
        setJob(detail);
        setSeries(metrics);
        setLogs(logLines.lines);
        setError('');
        return pollInterval(detail.status);
      } catch (failure) {
        if (controller.signal.aborted) return null;
        setError(failure.message);
        return SLOW_POLL_MS;
      }
    }, controller.signal);
    return () => {
      handle.stop();
      controller.abort();
    };
  }, [projectId, jobId, attempt]);

  const live = Boolean(job && ACTIVE_STATUSES.has(job.status));
  const primary = useMemo(() => primarySeriesName(series), [series]);
  const others = series.filter((entry) => entry.name !== primary);

  return (
    <>
      <header className="brand">Training Server</header>
      <div className="layout">
        <aside className="sidebar">
          <nav className="nav" aria-label="Main">
            <a className="nav-item" href="#" onClick={(event) => { event.preventDefault(); onNavigate('projects'); }}><span className="nav-icon" aria-hidden="true">▣</span>Projects</a>
            <a className="nav-item active" href="#" onClick={(event) => { event.preventDefault(); onNavigate('training-jobs'); }} aria-current="page"><span className="nav-icon" aria-hidden="true">◉</span>Training Jobs</a>
            <a className="nav-item" href="#" onClick={(event) => { event.preventDefault(); onNavigate('executions'); }}><span className="nav-icon" aria-hidden="true">▶</span>Executions</a>
            <a className="nav-item" href="#" onClick={(event) => { event.preventDefault(); onNavigate('outputs'); }}><span className="nav-icon" aria-hidden="true">▤</span>Outputs</a>
            <a className="nav-item" href="#"><span className="nav-icon" aria-hidden="true">⚙</span>Settings</a>
          </nav>
        </aside>
        <div className="content">
          <main className="dashboard">
            <div className="page-head">
              <h1>
                <a className="run-back" href="#" onClick={(event) => { event.preventDefault(); onNavigate('training-jobs'); }}>←</a>
                {live ? 'Live training run' : 'Training run'}
              </h1>
              {job && <span className="run-meta run-meta-muted"><span title={job.id}>{job.id.slice(0, 8)}</span>{job.active_execution_id && <span title={job.active_execution_id}>attempt {job.active_execution_id.slice(0, 8)}</span>}</span>}
            </div>
            {error && (
              <div role="alert" className="run-error">
                {error} <button type="button" onClick={() => setAttempt((value) => value + 1)}>Retry</button>
              </div>
            )}
            {!job && !error && <div className="card run-loading" role="status">Loading run…</div>}
            {job && (
              <>
                {live
                  ? <LiveHeader job={job} progress={job.progress} />
                  : <CompletedHeader job={job} execution={job.execution} progress={job.progress} />}
                {!live && series.length > 0 && <SummaryCards series={series} />}
                {series.length === 0 && !job.startup_check && (
                  <section className="card run-no-metrics">
                    <h2 className="card-title">{live ? 'No metrics yet' : 'No metrics recorded'}</h2>
                    <p>Metrics appear once the script appends lines to <code>metrics.jsonl</code> in the output directory (or prints single-line JSON per epoch).</p>
                  </section>
                )}
                {primary && (
                  <LineChart name={primary} points={series.find((entry) => entry.name === primary).points} large hoverStep={hoverStep} onHoverStep={setHoverStep} />
                )}
                {others.length > 0 && (
                  <section className="run-grid" aria-label="Metric panels">
                    {others.map((entry) => (
                      <LineChart key={entry.name} name={entry.name} points={entry.points} height={160} hoverStep={hoverStep} onHoverStep={setHoverStep} />
                    ))}
                  </section>
                )}
                <LogConsole lines={logs} follow={live} />
              </>
            )}
          </main>
        </div>
      </div>
    </>
  );
}
