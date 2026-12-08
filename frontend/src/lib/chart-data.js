// Pure helpers that turn metric series into SVG chart geometry.
// Kept framework-free so they can be unit tested with node --test.

export const PADDING = { top: 12, right: 16, bottom: 32, left: 52 };

// Fraction of the value span added as headroom above/below the data so the
// line does not touch the plot edges, like a regular plotted graph.
const Y_HEADROOM = 0.08;

// Padded value domain used for the y scale: min/max plus headroom, or a
// ±0.5 band for flat series so min/max markers do not collapse.
export function paddedDomain(points) {
  if (!points.length) return { low: 0, high: 1 };

  const { min, max } = seriesExtents(points);
  if (min === max) return { low: min - 0.5, high: max + 0.5 };

  const pad = (max - min) * Y_HEADROOM;
  return { low: min - pad, high: max + pad };
}

// Nice round tick values covering [min, max] (1/2/5 × 10^k steps),
// de-duplicated against floating point drift.
export function numericTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];

  const rawStep = (max - min) / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const residual = rawStep / magnitude;
  // d3-style breakpoints between the 1/2/5/10 multipliers.
  const multiplier =
    residual >= Math.sqrt(50)
      ? 10
      : residual >= Math.sqrt(10)
        ? 5
        : residual >= Math.sqrt(2)
          ? 2
          : 1;

  const step = multiplier * magnitude;
  const quotient = min / step;
  const rounded = Math.round(quotient);
  const firstIndex = Math.ceil(Math.abs(quotient - rounded) < 1e-9 ? rounded : quotient);

  const ticks = [];
  for (let index = firstIndex; ; index += 1) {
    const value = Number((index * step).toPrecision(12));
    if (value > max) break;
    ticks.push(value);
  }

  return ticks;
}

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
// X is linear in step; Y is linear in value across the padded domain, so the
// curve gets headroom above and below instead of touching the plot edges.
// Single-point series get a flat centered line; constant series keep the
// midpoint height so min/max markers do not collapse.
export function scalePoints(points, width, height, padding = PADDING) {
  if (!points.length) return [];

  const { minStep, maxStep } = seriesExtents(points);
  const { low, high } = paddedDomain(points);
  const left = padding.left;
  const right = width - padding.right;
  const top = padding.top;
  const bottom = height - padding.bottom;

  return points.map((point, index) => ({
    ...point,
    x:
      maxStep === minStep
        ? (left + right) / 2
        : left + ((point.step - minStep) / (maxStep - minStep)) * (right - left),
    y: bottom - ((point.value - low) / (high - low)) * (bottom - top),
    index,
  }));
}

// Epoch the given step belongs to, from the nearest logged point.
// Epoch 0 means "not tracked", reported as null.
export function epochForStep(scaled, step) {
  let best = null;
  let bestDistance = Infinity;

  for (const point of scaled) {
    const distance = Math.abs(point.step - step);
    if (distance < bestDistance) {
      best = point;
      bestDistance = distance;
    }
  }

  return best && best.epoch ? best.epoch : null;
}

// X-axis ticks in step space: nice round step values mapped through the same
// linear scale as the points, for series without epoch tracking.
export function xTicks(scaled, maxTicks = 8) {
  if (!scaled.length) return [];
  if (scaled.length === 1) {
    const only = scaled[0];
    return [{ x: only.x, value: only.step, epoch: only.epoch || null }];
  }

  let left = Infinity;
  let right = -Infinity;
  let minStep = Infinity;
  let maxStep = -Infinity;

  for (const point of scaled) {
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    minStep = Math.min(minStep, point.step);
    maxStep = Math.max(maxStep, point.step);
  }

  return numericTicks(minStep, maxStep, maxTicks).map((value) => ({
    value,
    epoch: epochForStep(scaled, value),
    x: left + ((value - minStep) / (maxStep - minStep)) * (right - left),
  }));
}

// X-axis ticks for epoch-tracked series: nice round epoch numbers (e20,
// e40, …), evenly spaced, positioned at the first point logged in that
// epoch. Returns null when the series has no epoch data.
export function epochAxisTicks(scaled, maxTicks = 8) {
  const firstByEpoch = new Map();

  for (const point of scaled) {
    if (!point.epoch) continue;
    if (!firstByEpoch.has(point.epoch)) firstByEpoch.set(point.epoch, point);
  }
  if (!firstByEpoch.size) return null;

  const epochs = [...firstByEpoch.keys()].sort((a, b) => a - b);

  return numericTicks(epochs[0], epochs[epochs.length - 1], maxTicks).map((epoch) => {
    let nearest = epochs[0];
    for (const candidate of epochs) {
      if (Math.abs(candidate - epoch) < Math.abs(nearest - epoch)) nearest = candidate;
    }

    const point = firstByEpoch.get(nearest);
    return { value: point.step, epoch: nearest, x: point.x };
  });
}

// Y-axis ticks: nice values across the padded domain, mapped to pixels.
export function yTicks(points, height, padding = PADDING, count = 4) {
  const { low, high } = paddedDomain(points);
  const top = padding.top;
  const bottom = height - padding.bottom;

  return numericTicks(low, high, count).map((value) => ({
    value,
    y: bottom - ((value - low) / (high - low)) * (bottom - top),
  }));
}

// Concise axis label: compact form for large magnitudes (81234 → 81.2K,
// 1.234e6 → 1.23M), trimmed decimals for fractions (0.5000 → 0.5).
export function formatTick(value) {
  const abs = Math.abs(value);
  if (value === 0) return '0';
  if (abs >= 1000) {
    const compact = new Intl.NumberFormat('en', {
      notation: 'compact',
      maximumSignificantDigits: 3,
    });
    return compact.format(value);
  }

  const formatted = formatValue(value);
  if (formatted.includes('e')) return formatted;
  return formatted.includes('.') ? formatted.replace(/0+$/, '').replace(/\.$/, '') : formatted;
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
