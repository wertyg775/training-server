import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAST_POLL_MS, SLOW_POLL_MS, pollInterval, sleep, startPolling } from './polling.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('active statuses poll fast and terminal statuses stop polling', () => {
  assert.equal(pollInterval('running'), FAST_POLL_MS);
  assert.equal(pollInterval('building'), FAST_POLL_MS);
  assert.equal(pollInterval('queued'), FAST_POLL_MS);
  assert.equal(pollInterval('finished'), null);
  assert.equal(pollInterval('failed'), null);
  assert.equal(pollInterval('cancelled'), null);
  assert.equal(pollInterval('checked'), SLOW_POLL_MS);
});

test('startPolling repeats the tick with the delay it returns', async () => {
  let ticks = 0;
  const handle = startPolling(async () => {
    ticks += 1;
    return ticks < 3 ? 5 : null;
  });
  await wait(60);
  assert.equal(ticks, 3);
  assert.equal(handle.stopped, false);
});

test('a null delay stops the loop without another tick', async () => {
  let ticks = 0;
  startPolling(async () => {
    ticks += 1;
    return null;
  });
  await wait(20);
  assert.equal(ticks, 1);
});

test('stop() prevents further ticks while sleeping', async () => {
  let ticks = 0;
  const handle = startPolling(async () => {
    ticks += 1;
    return 30;
  });
  await wait(5);
  handle.stop();
  await wait(80);
  assert.equal(ticks, 1);
});

test('aborting the signal stops the loop mid-sleep', async () => {
  let ticks = 0;
  const controller = new AbortController();
  startPolling(async () => {
    ticks += 1;
    return 40;
  }, controller.signal);
  await wait(5);
  controller.abort();
  await wait(80);
  assert.equal(ticks, 1);
});

test('an uncaught tick failure ends the loop', async () => {
  let ticks = 0;
  startPolling(async () => {
    ticks += 1;
    if (ticks > 1) throw new Error('boom');
    return 5;
  });
  await wait(40);
  assert.equal(ticks, 2);
});

test('sleep resolves after the delay and rejects when aborted', async () => {
  const start = Date.now();
  await sleep(15);
  assert.ok(Date.now() - start >= 10);
  const controller = new AbortController();
  const pending = sleep(1000, controller.signal);
  controller.abort();
  await assert.rejects(pending);
});
