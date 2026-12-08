import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  epochAxisTicks,
  epochForStep,
  formatDuration,
  formatValue,
  indexForStep,
  latestValue,
  nearestIndex,
  numericTicks,
  paddedDomain,
  primarySeriesName,
  scalePoints,
  seriesExtents,
  seriesSummary,
  trend,
  xTicks,
  yTicks,
} from './chart-data.js';

const point = (step, value, epoch = 0) => ({ step, value, epoch });

test('prefers loss for the hero chart, else the first series', () => {
  assert.equal(primarySeriesName([{ name: 'val_loss' }, { name: 'loss' }, { name: 'lr' }]), 'loss');
  assert.equal(primarySeriesName([{ name: 'accuracy' }, { name: 'lr' }]), 'accuracy');
  assert.equal(primarySeriesName([]), null);
});

test('computes value and step extents', () => {
  assert.deepEqual(seriesExtents([point(10, 0.5), point(30, 0.2), point(20, 0.8)]), {
    min: 0.2,
    max: 0.8,
    minStep: 10,
    maxStep: 30,
  });
  assert.deepEqual(seriesExtents([point(4, 2)]), { min: 2, max: 2, minStep: 4, maxStep: 4 });
});

test('scales points into the padded viewBox linearly', () => {
  const scaled = scalePoints([point(0, 0), point(100, 1)], 600, 200);
  assert.equal(scaled[0].x, 52); // left padding
  assert.equal(scaled[1].x, 584); // width - right padding
  // Y domain is padded with 8% headroom, so the curve stays inside the axes.
  assert.ok(Math.abs(scaled[0].y - 157.24) < 0.01);
  assert.ok(Math.abs(scaled[1].y - 22.76) < 0.01);
});

test('single-point series get a flat centered line', () => {
  const [only] = scalePoints([point(7, 3)], 600, 200);
  assert.equal(only.x, (52 + 584) / 2);
  assert.equal(only.y, (12 + 168) / 2);
});

test('constant series keep the midpoint height', () => {
  const scaled = scalePoints([point(0, 1), point(10, 1)], 600, 200);
  assert.ok(scaled.every((entry) => entry.y === (12 + 168) / 2));
});

test('numericTicks returns nice 1/2/5×10^k values covering the range', () => {
  assert.deepEqual(numericTicks(2, 118, 5), [20, 40, 60, 80, 100]);
  assert.deepEqual(numericTicks(0, 1, 5), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.deepEqual(numericTicks(5, 5), [5]);
  assert.deepEqual(numericTicks(-0.4, 0.4, 5), [-0.4, -0.2, 0, 0.2, 0.4]);
});

test('paddedDomain adds headroom and handles flat series', () => {
  assert.deepEqual(paddedDomain([point(0, 0), point(100, 1)]), { low: -0.08, high: 1.08 });
  assert.deepEqual(paddedDomain([point(0, 5)]), { low: 4.5, high: 5.5 });
  assert.deepEqual(paddedDomain([]), { low: 0, high: 1 });
});

test('yTicks map nice values to pixels inside the padded plot area', () => {
  const points = [point(0, 0), point(100, 1)];
  const ticks = yTicks(points, 200);
  assert.ok(ticks.length >= 3);
  assert.ok(ticks.every((tick) => tick.y >= 12 && tick.y <= 178));
  const ys = ticks.map((tick) => tick.y);
  assert.deepEqual(
    ys,
    [...ys].sort((a, b) => b - a),
  );
});

test('xTicks produce evenly spaced step ticks aligned with the point scale', () => {
  const scaled = scalePoints([point(0, 1), point(120, 2)], 600, 200);
  const ticks = xTicks(scaled);
  assert.deepEqual(
    ticks.map((tick) => tick.value),
    [0, 20, 40, 60, 80, 100, 120],
  );
  const xs = ticks.map((tick) => tick.x);
  assert.deepEqual(
    xs,
    [...xs].sort((a, b) => a - b),
  );
  assert.equal(ticks[0].x, 52); // left padding
  assert.equal(ticks[ticks.length - 1].x, 584); // width - right padding
  assert.ok(ticks.every((tick) => tick.epoch === null));
});

test('epochAxisTicks produce standardised e-labels at consistent spacing', () => {
  // 120 epochs, steps 0..119, epochs 1..120 (like the longrun example).
  const points = Array.from({ length: 120 }, (_, index) => point(index, 1, index + 1));
  const scaled = scalePoints(points, 600, 200);
  const ticks = epochAxisTicks(scaled, 8);
  assert.deepEqual(
    ticks.map((tick) => tick.epoch),
    [20, 40, 60, 80, 100, 120],
  );
  const xs = ticks.map((tick) => tick.x);
  assert.deepEqual(
    xs,
    [...xs].sort((a, b) => a - b),
  );
  const gaps = xs.slice(1).map((x, index) => x - xs[index]);
  assert.ok(gaps.every((gap) => Math.abs(gap - gaps[0]) < 1e-6));
  assert.equal(epochAxisTicks(scalePoints([point(0, 1)], 600, 200)), null);
});

test('epochForStep resolves the epoch of the nearest logged point', () => {
  const scaled = scalePoints([point(0, 1, 1), point(24, 2, 2), point(48, 3, 3)], 600, 200);
  assert.equal(epochForStep(scaled, 24), 2);
  assert.equal(epochForStep(scaled, 30), 2);
  assert.equal(epochForStep(scaled, 0), 1);
  assert.equal(epochForStep(scalePoints([point(5, 1, 0)], 600, 200), 5), null);
});

test('nearestIndex finds the closest pixel and indexForStep maps across series', () => {
  const scaled = scalePoints([point(0, 5), point(50, 6), point(100, 7)], 600, 200);
  assert.equal(nearestIndex(scaled, scaled[1].x + 1), 1);
  assert.equal(indexForStep([point(0, 1), point(10, 2)], 8), 1);
  assert.equal(indexForStep([point(0, 1), point(10, 2)], 4), 0);
  assert.equal(indexForStep([point(0, 1)], null), null);
});

test('latestValue, trend and formatting helpers', () => {
  assert.equal(latestValue([point(1, 0.5), point(2, 0.4)]).step, 2);
  assert.equal(latestValue([]), null);
  assert.equal(trend([point(0, 0.5), point(1, 0.4)]), 'down');
  assert.equal(trend([point(0, 0.4), point(1, 0.5)]), 'up');
  assert.equal(trend([point(0, 0.4), point(1, 0.4)]), 'flat');
  assert.equal(trend([point(0, 0.4)]), 'flat');
  assert.equal(formatValue(0.39874), '0.3987');
  assert.equal(formatValue(12.345), '12.35');
  assert.equal(formatValue(1234), '1.23e+3');
  assert.equal(formatValue(0), '0');
  assert.equal(formatValue(null), '-');
  assert.equal(formatDuration(45), '45s');
  assert.equal(formatDuration(130), '2m 10s');
  assert.equal(formatDuration(4500), '1h 15m');
  assert.equal(formatDuration(null), null);
});
test('seriesSummary reports final, best and count per series', () => {
  const loss = { name: 'loss', points: [point(10, 0.9), point(20, 0.4), point(30, 0.55)] };
  const lr = { name: 'lr', points: [point(10, 0.001), point(20, 0.001)] };
  assert.deepEqual(seriesSummary([loss, lr]), [
    { name: 'loss', count: 3, final: 0.55, finalStep: 30, best: 0.4, bestStep: 20 },
    { name: 'lr', count: 2, final: 0.001, finalStep: 20, best: 0.001, bestStep: 10 },
  ]);
  assert.deepEqual(seriesSummary([{ name: 'empty', points: [] }]), [
    { name: 'empty', count: 0, final: null, finalStep: null, best: null, bestStep: null },
  ]);
});
