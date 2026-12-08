import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatMib,
  gpuLabel,
  memoryPercent,
  memoryPoints,
  samplePoints,
  utilizationPoints,
  waitedLabel,
  workerOnline,
} from './overview-data.js';

const SAMPLES = [
  { utilization: 12.5, memory_used_mib: 1024, sampled_at: '2026-10-01T10:00:00Z' },
  { utilization: 99, memory_used_mib: 2048, sampled_at: '2026-10-01T10:00:20Z' },
  { utilization: 0, memory_used_mib: 512, sampled_at: '2026-10-01T10:00:40Z' },
];

test('shapes samples into index-based chart points per field', () => {
  const points = samplePoints(SAMPLES, 'utilization');
  assert.deepEqual(points, [
    { step: 0, epoch: 0, value: 12.5, logged_at: '2026-10-01T10:00:00Z' },
    { step: 1, epoch: 0, value: 99, logged_at: '2026-10-01T10:00:20Z' },
    { step: 2, epoch: 0, value: 0, logged_at: '2026-10-01T10:00:40Z' },
  ]);
  assert.deepEqual(utilizationPoints(null), []);
  assert.deepEqual(
    memoryPoints(SAMPLES).map((point) => point.value),
    [1024, 2048, 512],
  );
});

test('formats memory sizes and percentages', () => {
  assert.equal(formatMib(512), '512 MiB');
  assert.equal(formatMib(2048), '2.0 GiB');
  assert.equal(formatMib(null), '-');
  assert.equal(formatMib('nan'), '-');
  assert.equal(memoryPercent(12288, 24576), 50);
  assert.equal(memoryPercent(30000, 24576), 100); // capped
  assert.equal(memoryPercent(null, 24576), null);
  assert.equal(memoryPercent(100, 0), null);
});

test('labels GPU identifiers and queue wait times', () => {
  assert.equal(gpuLabel('GPU-96b1276b-2a54-4f5e-8f6e-b4a1b1234567'), 'GPU 96b1276b…');
  assert.equal(gpuLabel('0'), 'GPU 0');
  assert.equal(gpuLabel(''), '-');
  assert.equal(waitedLabel(45), '45s');
  assert.equal(waitedLabel(125), '2m 5s');
  assert.equal(waitedLabel(7260), '2h 1m');
  assert.equal(waitedLabel(null), '-');
});

test('treats the worker as online only with a fresh heartbeat', () => {
  assert.equal(workerOnline({ last_seen: '2026-10-01T10:00:00Z', stale: false }), true);
  assert.equal(workerOnline({ last_seen: '2026-10-01T10:00:00Z', stale: true }), false);
  assert.equal(workerOnline({ last_seen: null, stale: true }), false);
  assert.equal(workerOnline(null), false);
});
