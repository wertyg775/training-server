import React, { useEffect, useRef, useState } from 'react';
import { listExecutions } from '../lib/api.js';
import { LIST_POLL_MS, startPolling } from '../lib/polling.js';
import { executionStateLabel, shortGpu, timeAgo } from '../lib/format.js';
import { AppHeader, AppNav } from '../components/Shell.jsx';
import '../../styles.css';

export default function ExecutionsPage({ onNavigate }) {
  const [executions, setExecutions] = useState([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const selectAll = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');

    const handle = startPolling(async (signal) => {
      try {
        const data = await listExecutions(signal);
        if (signal.aborted) return null;
        setExecutions(data);
        setError('');
        setLoading(false);
        return LIST_POLL_MS;
      } catch (failure) {
        if (signal.aborted) return null;
        setLoading(false);
        setError(failure.message);
        return null;
      }
    }, controller.signal);

    return () => {
      handle.stop();
      controller.abort();
    };
  }, [attempt]);

  const term = query.trim().toLowerCase();
  const visible = executions.filter(
    (execution) =>
      !term ||
      execution.id.toLowerCase().includes(term) ||
      execution.project_name.toLowerCase().includes(term) ||
      execution.entrypoint.toLowerCase().includes(term) ||
      executionStateLabel(execution.state).toLowerCase().includes(term),
  );

  const showEmptyState = !loading && !error && visible.length === 0 && !term;
  const allSelected =
    visible.length > 0 && visible.every((execution) => selected.has(execution.id));
  const someSelected = visible.some((execution) => selected.has(execution.id));

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = someSelected && !allSelected;
  }, [someSelected, allSelected]);

  function toggleSelection(ids, checked) {
    setSelected((previous) => {
      const next = new Set(previous);
      ids.forEach((id) => (checked ? next.add(id) : next.delete(id)));
      return next;
    });
  }

  return (
    <>
      <AppHeader />
      <div className="layout">
        <AppNav active="executions" onNavigate={onNavigate} />

        <div className="content">
          <main className="dashboard">
            <div className="page-head">
              <h1>Executions</h1>
            </div>

            <section aria-label="Executions" aria-busy={loading}>
              {!showEmptyState && (
                <input
                  className="project-search"
                  type="search"
                  aria-label="Search executions"
                  placeholder="Search executions"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}

              {showEmptyState ? (
                <div className="projects-empty-state" role="status">
                  <div className="empty-state-content">
                    <svg className="empty-execution-icon" viewBox="0 0 64 64" aria-hidden="true">
                      <circle cx="32" cy="32" r="29" />
                      <path d="M25 19v26l20-13-20-13Z" />
                    </svg>
                    <h2>No executions yet</h2>
                    <p>Submit a training job to see its attempts here.</p>
                  </div>
                </div>
              ) : (
                <table className="projects-table">
                  <thead>
                    <tr>
                      <th className="col-check">
                        <input
                          ref={selectAll}
                          type="checkbox"
                          aria-label="Select all executions"
                          checked={allSelected}
                          disabled={!visible.length}
                          onChange={(event) =>
                            toggleSelection(
                              visible.map((execution) => execution.id),
                              event.target.checked,
                            )
                          }
                        />
                      </th>
                      <th>Execution</th>
                      <th>Project</th>
                      <th>Entrypoint</th>
                      <th className="col-status">State</th>
                      <th>GPU</th>
                      <th>Created</th>
                      <th>Finished</th>
                      <th>Result</th>
                    </tr>
                  </thead>

                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={9} role="status">
                          Loading executions…
                        </td>
                      </tr>
                    ) : error ? (
                      <tr>
                        <td colSpan={9}>
                          <span role="alert">{error}</span>{' '}
                          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                            Retry
                          </button>
                        </td>
                      </tr>
                    ) : visible.length === 0 ? (
                      <tr>
                        <td colSpan={9} role="status">
                          No matching executions.
                        </td>
                      </tr>
                    ) : (
                      visible.map((execution) => (
                        <tr
                          key={execution.id}
                          className="project-row"
                          onClick={() =>
                            onNavigate('training-run', {
                              projectId: execution.project_id,
                              jobId: execution.training_job_id,
                            })
                          }
                        >
                          <td onClick={(event) => event.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`Select execution ${execution.id}`}
                              checked={selected.has(execution.id)}
                              onChange={(event) =>
                                toggleSelection([execution.id], event.target.checked)
                              }
                            />
                          </td>
                          <td className="name mono" title={execution.id}>
                            {execution.id.slice(0, 8)}
                          </td>
                          <td title={execution.project_name}>{execution.project_name}</td>
                          <td className="repo" title={execution.entrypoint}>
                            {execution.entrypoint}
                          </td>
                          <td>
                            <span className={`status-pill status-${execution.state}`}>
                              {executionStateLabel(execution.state)}
                            </span>
                          </td>
                          <td title={execution.assigned_gpu}>{shortGpu(execution.assigned_gpu)}</td>
                          <td title={execution.created_at}>{timeAgo(execution.created_at)}</td>
                          <td title={execution.finished_at || undefined}>
                            {timeAgo(execution.finished_at)}
                          </td>
                          <td className="repo" title={execution.error || undefined}>
                            {execution.error ||
                              (execution.exit_code == null ? '-' : `Exit ${execution.exit_code}`)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}
            </section>
          </main>
        </div>
      </div>
    </>
  );
}
