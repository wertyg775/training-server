// Display formatting shared across pages: lifecycle labels, relative and
// absolute times, durations, file sizes and GPU ids. Framework-free so it
// stays unit-testable with node --test.

// Training job lifecycle (Training Jobs list, training run page).
export const JOB_STATUS_LABELS = {
  checked: 'Ready to submit',
  queued: 'Queued',
  building: 'Building image',
  running: 'Running',
  finished: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

// Container execution lifecycle (Executions and Outputs lists).
export const EXECUTION_STATE_LABELS = {
  building: 'Building image',
  starting: 'Starting',
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function jobStatusLabel(status) {
  return JOB_STATUS_LABELS[status] || status;
}

export function executionStateLabel(state) {
  return EXECUTION_STATE_LABELS[state] || state;
}

// "Just now", "5 minutes ago", "1 day ago"; '-' for missing or invalid dates.
export function timeAgo(value, now = Date.now()) {
  if (!value) return '-';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  const seconds = Math.max(0, Math.floor((now - date.getTime()) / 1000));
  if (seconds < 60) return 'Just now';

  const [amount, unit] =
    seconds < 3600
      ? [Math.floor(seconds / 60), 'minute']
      : seconds < 86400
        ? [Math.floor(seconds / 3600), 'hour']
        : [Math.floor(seconds / 86400), 'day'];

  return `${amount} ${unit}${amount === 1 ? '' : 's'} ago`;
}

// Locale date and time, e.g. "8 Dec 2026, 17:52"; '-' for invalid dates.
export function formatDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    date,
  );
}

// Run duration with seconds precision: "1h 2m 3s", "4m 5s", "6s".
export function formatSeconds(seconds) {
  if (seconds == null) return null;

  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

// Binary file size: "512 B", "1.5 KiB", "967.0 MiB".
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;

  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length);
  return `${(bytes / 1024 ** power).toFixed(1)} ${units[power - 1]}`;
}

// GPU UUIDs are long; show the first 12 characters (full id goes in a tooltip).
export function shortGpu(id) {
  if (!id) return '-';
  return id.length > 12 ? `${id.slice(0, 12)}…` : id;
}
