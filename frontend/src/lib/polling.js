// Polling cadence for the training run dashboard: fast while a run is active,
// slower otherwise, and stopped once the job reaches a terminal state.

export const ACTIVE_STATUSES = new Set(['queued', 'building', 'running']);
export const TERMINAL_STATUSES = new Set(['finished', 'failed', 'cancelled']);

export const FAST_POLL_MS = 5000;
export const SLOW_POLL_MS = 15000;

// Shared by the Jobs and Executions list pages, which auto-refresh in the
// background but keep their one-shot retry flow on failure.
export const LIST_POLL_MS = 10000;

export function pollInterval(status) {
  if (ACTIVE_STATUSES.has(status)) return FAST_POLL_MS;
  if (TERMINAL_STATUSES.has(status)) return null;
  return SLOW_POLL_MS;
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Runs `tick` immediately, then waits for the delay it returns before running
// it again. A tick returns null to stop the loop. `stop()` halts after (and
// aborts any sleep in flight via the passed AbortSignal), never mid-fetch —
// ticks own their fetch cancellation through the signal they are given.
export function startPolling(tick, signal) {
  let stopped = false;
  const handle = {
    stop() {
      stopped = true;
    },
    get stopped() {
      return stopped;
    },
  };

  (async () => {
    while (!stopped && !signal?.aborted) {
      let delay;
      try {
        delay = await tick(signal);
      } catch {
        return; // a tick that fails outright ends the loop; ticks handle their own retries
      }

      if (stopped || signal?.aborted || delay == null) return;

      try {
        await sleep(delay, signal);
      } catch {
        return;
      }
    }
  })();

  return handle;
}
