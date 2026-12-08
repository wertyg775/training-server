// Data shaping for the monitoring overview page. Kept dependency-free and
// framework-free so it stays unit-testable with node --test.

// Chart points for one sample series: X is the sample index (there is no
// meaningful step), Y is the chosen field of each sample.
export function samplePoints(samples, field) {
  return (samples || []).map((sample, index) => ({
    step: index,
    epoch: 0,
    value: sample[field],
    logged_at: sample.sampled_at,
  }));
}

export function utilizationPoints(samples) {
  return samplePoints(samples, 'utilization');
}

export function memoryPoints(samples) {
  return samplePoints(samples, 'memory_used_mib');
}

export function formatMib(mib) {
  if (mib == null || Number.isNaN(Number(mib))) return '-';
  if (Math.abs(mib) >= 1024) return `${(mib / 1024).toFixed(1)} GiB`;
  return `${Math.round(mib)} MiB`;
}

export function memoryPercent(used, total) {
  if (used == null || !total) return null;
  return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
}

export function gpuLabel(id) {
  if (!id) return '-';
  if (/^GPU-([a-fA-F0-9-]+)$/.test(id)) {
    const short = id.replace(/^GPU-/, '').slice(0, 8);
    return `GPU ${short}…`;
  }
  return `GPU ${id}`;
}

export function workerOnline(worker) {
  return Boolean(worker && worker.last_seen && !worker.stale);
}

export function waitedLabel(seconds) {
  if (seconds == null || Number.isNaN(Number(seconds))) return '-';

  const total = Math.floor(seconds);
  const [hours, minutes, secs] = [
    Math.floor(total / 3600),
    Math.floor((total % 3600) / 60),
    total % 60,
  ];

  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}
