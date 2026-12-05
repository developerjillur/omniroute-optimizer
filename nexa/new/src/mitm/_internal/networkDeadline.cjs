"use strict";

// A busy event loop can run its timers before polling a socket that is already readable.
// Let one short poll window drain queued I/O only when the timer itself ran materially late.
const LATE_TIMER_MS = 250;
const POLL_WINDOW_MS = 25;

/**
 * @param {number} delayMs
 * @param {() => void} expire
 * @param {boolean} [unref]
 * @returns {() => void} Cancel either stage when the request completes.
 */
function scheduleNetworkDeadline(delayMs, expire, unref = false) {
  const dueAt = performance.now() + delayMs;
  let timer = setTimeout(() => {
    if (performance.now() - dueAt < LATE_TIMER_MS) {
      expire();
      return;
    }
    timer = setTimeout(expire, POLL_WINDOW_MS);
    if (unref) timer.unref?.();
  }, delayMs);
  if (unref) timer.unref?.();
  return () => clearTimeout(timer);
}

module.exports = { scheduleNetworkDeadline };
