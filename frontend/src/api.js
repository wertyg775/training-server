async function request(path, options = {}, base = '/api/projects') {
  const response = await fetch(`${base}${path}`, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error || data?.detail;
    throw new Error(typeof detail === 'string' ? detail : `Request failed (${response.status}).`);
  }
  return data;
}

export async function listReadyProjects(signal) {
  const projects = await request('/ready', { signal });
  return projects.filter((project) => project.status === 'ready');
}

export function listTrainingJobs(signal) {
  return request('/training-jobs', { signal });
}

export function listExecutions(signal) {
  return request('/executions', { signal });
}

export function getMonitoringOverview(signal) {
  return request('/overview', { signal }, '/api/monitoring');
}

export function listOutputRuns(signal) {
  return request('/outputs', { signal });
}

export function outputDownloadUrl(executionId, path) {
  return `/api/projects/executions/${encodeURIComponent(executionId)}/output?${new URLSearchParams({ path })}`;
}

export function readProjectFile(projectId, path, signal) {
  return request(`/${encodeURIComponent(projectId)}/file?${new URLSearchParams({ path })}`, { signal });
}

export function submitTraining(projectId, entrypoint, epochs, datasetId, datasetTarget) {
  return request(`/${encodeURIComponent(projectId)}/training-jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entrypoint, epochs, ...(datasetId ? { dataset_id: datasetId } : {}), ...(datasetTarget ? { dataset_target: datasetTarget } : {}) }),
  });
}

export function uploadDataset(projectId, file) {
  const body = new FormData();
  body.append('file', file);
  return request(`/${encodeURIComponent(projectId)}/datasets`, { method: 'POST', body });
}

export function getTrainingJob(projectId, jobId, signal) {
  return request(`/${encodeURIComponent(projectId)}/training-jobs/${encodeURIComponent(jobId)}`, { signal });
}

export function getTrainingMetrics(projectId, jobId, executionId, signal) {
  const query = executionId ? `?${new URLSearchParams({ execution_id: executionId })}` : '';
  return request(`/${encodeURIComponent(projectId)}/training-jobs/${encodeURIComponent(jobId)}/metrics${query}`, { signal });
}

export function getTrainingLogs(projectId, jobId, tail = 200, signal) {
  return request(`/${encodeURIComponent(projectId)}/training-jobs/${encodeURIComponent(jobId)}/logs?${new URLSearchParams({ tail })}`, { signal });
}

export function listProjectFiles(projectId, path = '', signal) {
  const query = path ? `?${new URLSearchParams({ path })}` : '';
  return request(`/${encodeURIComponent(projectId)}/files${query}`, { signal });
}

// Prepared for the upload flow; the Upload Files button is intentionally unwired.
export function uploadProject(name, file, signal) {
  const body = new FormData();
  body.append('name', name);
  body.append('file', file);
  return request('/upload', { method: 'POST', body, signal });
}

export function confirmTraining(projectId, jobId) {
  return request(`/${encodeURIComponent(projectId)}/training-jobs/${encodeURIComponent(jobId)}/submit`, { method: 'POST' });
}
