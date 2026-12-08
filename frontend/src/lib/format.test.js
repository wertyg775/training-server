import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  executionStateLabel,
  formatBytes,
  formatDateTime,
  formatSeconds,
  jobStatusLabel,
  shortGpu,
  timeAgo,
} from './format.js';

test('jobStatusLabel maps known statuses and passes unknown ones through', () => {
  assert.equal(jobStatusLabel('checked'), 'Ready to submit');
  assert.equal(jobStatusLabel('building'), 'Building image');
  assert.equal(jobStatusLabel('mystery'), 'mystery');
});

test('executionStateLabel maps known states and passes unknown ones through', () => {
  assert.equal(executionStateLabel('succeeded'), 'Succeeded');
  assert.equal(executionStateLabel('starting'), 'Starting');
  assert.equal(executionStateLabel('mystery'), 'mystery');
});

test('timeAgo buckets into minutes, hours and days with plurals', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const ago = (seconds) => new Date(now - seconds * 1000).toISOString();

  assert.equal(timeAgo(ago(30), now), 'Just now');
  assert.equal(timeAgo(ago(60), now), '1 minute ago');
  assert.equal(timeAgo(ago(5 * 60), now), '5 minutes ago');
  assert.equal(timeAgo(ago(3600), now), '1 hour ago');
  assert.equal(timeAgo(ago(2 * 86400), now), '2 days ago');
});

test('timeAgo treats future dates as just now', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  assert.equal(timeAgo(new Date(now + 60_000).toISOString(), now), 'Just now');
});

test('timeAgo returns a dash for missing or invalid values', () => {
  assert.equal(timeAgo(null), '-');
  assert.equal(timeAgo(undefined), '-');
  assert.equal(timeAgo(''), '-');
  assert.equal(timeAgo('not a date'), '-');
});

test('formatDateTime returns a dash for invalid values and text otherwise', () => {
  assert.equal(formatDateTime('not a date'), '-');
  assert.match(formatDateTime('2026-12-08T12:00:00Z'), /2026/);
});

test('formatSeconds includes seconds at every scale', () => {
  assert.equal(formatSeconds(null), null);
  assert.equal(formatSeconds(6.9), '6s');
  assert.equal(formatSeconds(245), '4m 5s');
  assert.equal(formatSeconds(3723), '1h 2m 3s');
});

test('formatBytes uses binary units with one decimal', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KiB');
  assert.equal(formatBytes(5 * 1024 ** 3), '5.0 GiB');
});

test('shortGpu truncates long ids and dashes missing ones', () => {
  assert.equal(shortGpu(null), '-');
  assert.equal(shortGpu('0'), '0');
  assert.equal(shortGpu('GPU-3f9a1c2d-77e1'), 'GPU-3f9a1c2d…');
});
