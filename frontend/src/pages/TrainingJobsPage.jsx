import React, { useEffect, useRef, useState } from 'react';
import { confirmTraining, listTrainingJobs } from '../lib/api.js';
import { LIST_POLL_MS, startPolling } from '../lib/polling.js';
import { jobStatusLabel, timeAgo } from '../lib/format.js';
import { AppHeader, AppNav } from '../components/Shell.jsx';
import '../../styles.css';

export default function TrainingJobsPage({ onNavigate }) {
  const [jobs, setJobs] = useState([]);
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
        const data = await listTrainingJobs(signal);
        if (signal.aborted) return null;
        setJobs(data);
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

  const visible = jobs.filter((job) => {
    const term = query.trim().toLowerCase();
    if (!term) return true;
    return (
      job.project_name.toLowerCase().includes(term) || job.entrypoint.toLowerCase().includes(term)
    );
  });
  const showEmptyState = !loading && !error && visible.length === 0 && !query.trim();
  const allSelected = visible.length > 0 && visible.every((job) => selected.has(job.id));
  const someSelected = visible.some((job) => selected.has(job.id));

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
        <AppNav active="training-jobs" onNavigate={onNavigate} />

        <div className="content">
          <main className="dashboard">
            <div className="page-head">
              <h1>Training Jobs</h1>
            </div>

            <section aria-label="Training jobs" aria-busy={loading}>
              {!showEmptyState && (
                <input
                  className="project-search"
                  type="search"
                  aria-label="Search training jobs"
                  placeholder="Search training jobs"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}

              {showEmptyState ? (
                <div className="projects-empty-state" role="status">
                  <div className="empty-state-content">
                    <svg className="empty-folder-icon" viewBox="0 0 64 52" aria-hidden="true">
                      <path d="M3 11.5A5.5 5.5 0 0 1 8.5 6h17l5 6h25A5.5 5.5 0 0 1 61 17.5v25a5.5 5.5 0 0 1-5.5 5.5h-47A5.5 5.5 0 0 1 3 42.5v-31Z" />
                    </svg>
                    <h2>No training jobs yet</h2>
                    <p>Submit a training run from a project to begin.</p>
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
                          aria-label="Select all training jobs"
                          checked={allSelected}
                          disabled={!visible.length}
                          onChange={(event) =>
                            toggleSelection(
                              visible.map((job) => job.id),
                              event.target.checked,
                            )
                          }
                        />
                      </th>
                      <th>Project</th>
                      <th>Entrypoint</th>
                      <th className="col-status">Status</th>
                      <th className="col-gpu">GPU</th>
                      <th>Dataset</th>
                      <th>Created</th>
                      <th className="col-actions">Actions</th>
                    </tr>
                  </thead>

                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={8} role="status">
                          Loading training jobs…
                        </td>
                      </tr>
                    ) : error ? (
                      <tr>
                        <td colSpan={8}>
                          <span role="alert">{error}</span>{' '}
                          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                            Retry
                          </button>
                        </td>
                      </tr>
                    ) : visible.length === 0 ? (
                      <tr>
                        <td colSpan={8} role="status">
                          {query.trim() ? 'No matching training jobs.' : 'No training jobs yet.'}
                        </td>
                      </tr>
                    ) : (
                      visible.map((job) => (
                        <tr
                          key={job.id}
                          className="project-row"
                          onClick={() =>
                            onNavigate('training-run', { projectId: job.project_id, jobId: job.id })
                          }
                        >
                          <td onClick={(event) => event.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${job.entrypoint}`}
                              checked={selected.has(job.id)}
                              onChange={(event) => toggleSelection([job.id], event.target.checked)}
                            />
                          </td>
                          <td className="name" title={job.project_name}>
                            {job.project_name}
                          </td>
                          <td className="repo" title={job.entrypoint}>
                            {job.entrypoint}
                          </td>
                          <td title={job.error}>
                            <span className={`status-pill status-${job.status}`}>
                              {job.startup_check && job.status !== 'checked' ? 'Check: ' : ''}
                              {jobStatusLabel(job.status)}
                            </span>
                          </td>
                          <td>{job.requested_gpu}</td>
                          <td title={job.dataset?.name}>{job.dataset?.name || '-'}</td>
                          <td title={job.created_at}>{timeAgo(job.created_at)}</td>
                          <td>
                            {job.startup_check && job.status === 'checked' ? (
                              <button
                                className="table-action table-action-primary"
                                type="button"
                                onClick={async (event) => {
                                  event.stopPropagation();
                                  const button = event.currentTarget;
                                  button.disabled = true;
                                  try {
                                    await confirmTraining(job.project_id, job.id);
                                    setAttempt((value) => value + 1);
                                  } catch (failure) {
                                    setError(failure.message);
                                    button.disabled = false;
                                  }
                                }}
                              >
                                Submit training
                              </button>
                            ) : (
                              '-'
                            )}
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
