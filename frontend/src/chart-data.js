// Pure helpers that turn metric series into SVG chart geometry.
// Kept framework-free so they can be unit tested with node --test.

export const PADDING = { top: 16, right: 56, bottom: 22, left: 12 };

// Prefer the loss series for the hero chart, else the first series logged.
export function primarySeriesName(series) {
  if (series.some((entry) => entry.name === 'loss')) return 'loss';
  return series[0]?.name ?? null;
}

export function seriesExtents(points) {
  let min = Infinity;
  let max = -Infinity;
  let minStep = Infinity;
  let maxStep = -Infinity;
  for (const point of points) {
    if (point.value < min) min = point.value;
    if (point.value > max) max = point.value;
    if (point.step < minStep) minStep = point.step;
    if (point.step > maxStep) maxStep = point.step;
  }
  return { min, max, minStep, maxStep };
}

// Map points to pixel coordinates inside a viewBox of the given size.
// Single-point series get a flat centered line; constant series keep the
// midpoint height so min/max markers do not collapse.
export function scalePoints(points, width, height, padding = PADDING) {
  if (!points.length) return [];
  const { min, max, minStep, maxStep } = seriesExtents(points);
  const left = padding.left;
  const right = width - padding.right;
  const top = padding.top;
  const bottom = height - padding.bottom;
  const yLow = min === max ? min - 0.5 : min;
  const yHigh = min === max ? max + 0.5 : max;
  return points.map((point, index) => ({
    ...point,
    x: maxStep === minStep
      ? (left + right) / 2
      : left + ((point.step - minStep) / (maxStep - minStep)) * (right - left),
    y: bottom - ((point.value - yLow) / (yHigh - yLow)) * (bottom - top),
    index,
  }));
}

// One x-axis tick per distinct epoch (the first point seen at that epoch),
// downsampled to at most maxTicks evenly spread ticks, first and last kept.
export function epochTicks(scaled, maxTicks = 8) {
  const ticks = [];
  let current = null;
  for (const point of scaled) {
    if (point.epoch !== current) {
      current = point.epoch;
      ticks.push({ x: point.x, epoch: point.epoch });
    }
  }
  if (ticks.length <= maxTicks) return ticks;
  const picked = [ticks[0]];
  const stride = (ticks.length - 1) / (maxTicks - 1);
  for (let i = 1; i < maxTicks - 1; i += 1) {
    picked.push(ticks[Math.round(i * stride)]);
  }
  picked.push(ticks[ticks.length - 1]);
  return picked;
}

// Index of the point whose x is nearest the given pixel, for the crosshair.
export function nearestIndex(scaled, x) {
  let best = 0;
  let bestDistance = Infinity;
  for (const point of scaled) {
    const distance = Math.abs(point.x - x);
    if (distance < bestDistance) {
      best = point.index;
      bestDistance = distance;
    }
  }
  return best;
}

// Map a hovered pixel position on one chart to the equivalent point index on
// another series (shared crosshair across differently-sampled series).
export function indexForStep(points, step) {
  if (!points.length || step == null) return null;
  let best = 0;
  let bestDistance = Infinity;
  points.forEach((point, index) => {
    const distance = Math.abs(point.step - step);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export function latestValue(points) {
  return points.length ? points[points.length - 1] : null;
}

// Per-series summary for a completed run: final value, best (lowest) value
// and how many points were logged. Loss-style series minimize.
export function seriesSummary(series) {
  return series.map((entry) => {
    const last = entry.points[entry.points.length - 1];
    let best = entry.points[0] ?? null;
    for (const point of entry.points) {
      if (point.value < best.value) best = point;
    }
    return {
      name: entry.name,
      count: entry.points.length,
      final: last ? last.value : null,
      finalStep: last ? last.step : null,
      best: best ? best.value : null,
      bestStep: best ? best.step : null,
    };
  });
}

// 'down' | 'up' | 'flat' between the two most recent points, for the badge arrow.
export function trend(points) {
  if (points.length < 2) return 'flat';
  const delta = points[points.length - 1].value - points[points.length - 2].value;
  if (Math.abs(delta) < 1e-12) return 'flat';
  return delta < 0 ? 'down' : 'up';
}

export function formatValue(value) {
  if (value == null || Number.isNaN(value)) return '-';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1000 || abs < 0.001) return value.toExponential(2);
  if (abs >= 100) return value.toFixed(1);
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(4);
}

export function formatDuration(seconds) {
  if (seconds == null || Number.isNaN(seconds) || seconds < 0) return null;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}
