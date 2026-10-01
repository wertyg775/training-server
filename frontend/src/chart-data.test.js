import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  epochTicks,
  formatDuration,
  formatValue,
  indexForStep,
  latestValue,
  nearestIndex,
  primarySeriesName,
  scalePoints,
  seriesExtents,
  seriesSummary,
  trend,
} from './chart-data.js';

const point = (step, value, epoch = 0) => ({ step, value, epoch });

test('prefers loss for the hero chart, else the first series', () => {
  assert.equal(primarySeriesName([{ name: 'val_loss' }, { name: 'loss' }, { name: 'lr' }]), 'loss');
  assert.equal(primarySeriesName([{ name: 'accuracy' }, { name: 'lr' }]), 'accuracy');
  assert.equal(primarySeriesName([]), null);
});

test('computes value and step extents', () => {
  assert.deepEqual(seriesExtents([point(10, 0.5), point(30, 0.2), point(20, 0.8)]), { min: 0.2, max: 0.8, minStep: 10, maxStep: 30 });
  assert.deepEqual(seriesExtents([point(4, 2)]), { min: 2, max: 2, minStep: 4, maxStep: 4 });
});

test('scales points into the padded viewBox linearly', () => {
  const scaled = scalePoints([point(0, 0), point(100, 1)], 600, 200);
  assert.equal(scaled[0].x, 12); // left padding
  assert.equal(scaled[0].y, 178); // bottom padding
  assert.equal(scaled[1].x, 544); // width - right padding
  assert.equal(scaled[1].y, 16); // top padding
});

test('single-point series get a flat centered line', () => {
  const [only] = scalePoints([point(7, 3)], 600, 200);
  assert.equal(only.x, (12 + 544) / 2);
  assert.equal(only.y, (16 + 178) / 2);
});

test('constant series keep the midpoint height', () => {
  const scaled = scalePoints([point(0, 1), point(10, 1)], 600, 200);
  assert.ok(scaled.every((entry) => entry.y === (16 + 178) / 2));
});

test('epoch ticks mark the first point of each epoch', () => {
  const scaled = scalePoints([point(0, 1, 1), point(1, 1, 1), point(2, 1, 2), point(3, 1, 3)], 600, 200);
  const ticks = epochTicks(scaled);
  assert.deepEqual(ticks.map((tick) => tick.epoch), [1, 2, 3]);
});

test('epoch ticks are downsampled to the cap keeping first and last', () => {
  const points = Array.from({ length: 30 }, (_, index) => point(index, 1, index + 1));
  const ticks = epochTicks(scalePoints(points, 600, 200), 8);
  assert.equal(ticks.length, 8);
  assert.equal(ticks[0].epoch, 1);
  assert.equal(ticks[ticks.length - 1].epoch, 30);
  const xs = ticks.map((tick) => tick.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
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
