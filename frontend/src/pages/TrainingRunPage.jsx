import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getTrainingJob, getTrainingLogs, getTrainingMetrics } from '../lib/api.js';
import { formatValue, primarySeriesName, seriesSummary } from '../lib/chart-data.js';
import LineChart from '../components/LineChart.jsx';
import { ACTIVE_STATUSES, SLOW_POLL_MS, pollInterval, startPolling } from '../lib/polling.js';
import { formatSeconds, jobStatusLabel } from '../lib/format.js';
import { AppHeader, AppNav } from '../components/Shell.jsx';
import '../../styles.css';

function StatusPill({ status }) {
  return <span className={`status-pill status-${status}`}>{jobStatusLabel(status)}</span>;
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
  const percent =
    progress && progress.epoch_total
      ? Math.min(100, Math.round(((progress.epoch_current || 0) / progress.epoch_total) * 100))
      : null;
  return (
    <section className="run-progress card" aria-label="Run progress">
      <div className="run-progress-top">
        <StatusPill status={job.status} />
        {job.startup_check && (
          <span className="run-note">Startup check: metrics are not recorded</span>
        )}
        <RunHeaderMeta job={job} />
      </div>

      {job.startup_check ? (
        <p className="run-progress-line">
          Environment validation: {job.environment_validation?.message || 'pending'}
        </p>
      ) : (
        <>
          <div
            className="run-progress-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
          >
            <div
              className={
                percent != null
                  ? 'run-progress-fill'
                  : 'run-progress-fill run-progress-indeterminate'
              }
              style={percent != null ? { width: `${percent}%` } : undefined}
            />
          </div>

          <div className="run-progress-line">
            <span className="run-epoch">
              {progress?.epoch_current
                ? progress.epoch_total
                  ? `Epoch ${progress.epoch_current} / ${progress.epoch_total} (${percent}%)`
                  : `Epoch ${progress.epoch_current}, total unknown`
                : 'Waiting for the first epoch…'}
            </span>
            {progress?.elapsed_seconds != null && (
              <span>Elapsed {formatSeconds(progress.elapsed_seconds)}</span>
            )}
            {progress?.eta_seconds != null && (
              <span>ETA {formatSeconds(progress.eta_seconds)}</span>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// Completed view header: final status, attempt outcome, duration and error.
function CompletedHeader({ job, execution, progress }) {
  const startedAt = execution?.started_at && new Date(execution.started_at).getTime();
  const finishedAt = execution?.finished_at && new Date(execution.finished_at).getTime();
  const duration =
    startedAt && finishedAt ? (finishedAt - startedAt) / 1000 : progress?.elapsed_seconds;
  return (
    <section className="run-progress card" aria-label="Run result">
      <div className="run-progress-top">
        <StatusPill status={job.status} />
        {job.startup_check && (
          <span className="run-note">Startup check: metrics are not recorded</span>
        )}
        <RunHeaderMeta job={job} />
      </div>

      <div className="run-progress-line">
        {execution?.exit_code != null && <span>Exit code {execution.exit_code}</span>}
        {duration != null && <span>Ran for {formatSeconds(duration)}</span>}
        {execution?.finished_at && (
          <span>Finished {new Date(execution.finished_at).toLocaleString()}</span>
        )}
        {!job.error && execution?.exit_code == null && <span>Completed.</span>}
      </div>

      {job.error && <pre className="run-error-detail">{job.error}</pre>}
    </section>
  );
}

// Completed view: one compact stat card per series (name + final value),
// all six stacked horizontally in a single row.
function SummaryCards({ series }) {
  const summaries = seriesSummary(series);

  return (
    <section className="run-summary" aria-label="Final metrics">
      {summaries.map((entry) => (
        <div key={entry.name} className="card run-stat">
          <h3 className="run-stat-name">{entry.name}</h3>
          <div className="run-stat-final">{formatValue(entry.final)}</div>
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
      <AppHeader />
      <div className="layout">
        <AppNav active="training-jobs" onNavigate={onNavigate} />

        <div className="content">
          <main className="dashboard">
            <div className="page-head">
              <h1>
                <a
                  className="run-back"
                  href="#"
                  onClick={(event) => {
                    event.preventDefault();
                    onNavigate('training-jobs');
                  }}
                >
                  ←
                </a>
                {live ? 'Live training run' : 'Training run'}
              </h1>
              {job && (
                <span className="run-meta run-meta-muted">
                  <span title={job.id}>{job.id.slice(0, 8)}</span>
                  {job.active_execution_id && (
                    <span title={job.active_execution_id}>
                      attempt {job.active_execution_id.slice(0, 8)}
                    </span>
                  )}
                </span>
              )}
            </div>

            {error && (
              <div role="alert" className="run-error">
                {error}{' '}
                <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                  Retry
                </button>
              </div>
            )}

            {!job && !error && (
              <div className="card run-loading" role="status">
                Loading run…
              </div>
            )}

            {job && (
              <>
                {live ? (
                  <LiveHeader job={job} progress={job.progress} />
                ) : (
                  <CompletedHeader job={job} execution={job.execution} progress={job.progress} />
                )}
                {!live && series.length > 0 && <SummaryCards series={series} />}
                {series.length === 0 && !job.startup_check && (
                  <section className="card run-no-metrics">
                    <h2 className="card-title">
                      {live ? 'No metrics yet' : 'No metrics recorded'}
                    </h2>
                    <p>
                      Metrics appear once the script appends lines to <code>metrics.jsonl</code> in
                      the output directory (or prints single-line JSON per epoch).
                    </p>
                  </section>
                )}

                {primary && (
                  <section className="run-grid" aria-label="Metric charts">
                    <LineChart
                      name={primary}
                      points={series.find((entry) => entry.name === primary).points}
                      height={220}
                    />
                    {others.map((entry) => (
                      <LineChart
                        key={entry.name}
                        name={entry.name}
                        points={entry.points}
                        height={220}
                      />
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
