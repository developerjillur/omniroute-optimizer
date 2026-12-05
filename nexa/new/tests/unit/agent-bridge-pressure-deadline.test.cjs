"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { scheduleNetworkDeadline } = require("../../src/mitm/_internal/networkDeadline.cjs");
const { timeoutMs, watchProgress } = require("../../src/mitm/_internal/claudeProgress.cjs");

function clock(t) {
  let monotonic = 0;
  t.mock.method(performance, "now", () => monotonic);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return (timerMs, elapsedMs = timerMs) => {
    monotonic += elapsedMs;
    t.mock.timers.tick(timerMs);
  };
}

test("an on-time network timeout fires at its configured deadline", (t) => {
  const tick = clock(t);
  let calls = 0;
  scheduleNetworkDeadline(1000, () => calls++);
  tick(999);
  assert.equal(calls, 0);
  tick(1);
  assert.equal(calls, 1);
});

test("a late timer gives queued I/O one opportunity to cancel", (t) => {
  const tick = clock(t);
  let calls = 0;
  const cancel = scheduleNetworkDeadline(1000, () => calls++);
  tick(1000, 1500);
  assert.equal(calls, 0);
  cancel();
  tick(100);
  assert.equal(calls, 0);
});

test("a second scheduling delay cannot renew a silent request", (t) => {
  const tick = clock(t);
  let calls = 0;
  scheduleNetworkDeadline(1000, () => calls++, true);
  tick(1000, 1500);
  assert.equal(calls, 0);
  tick(25, 1500);
  assert.equal(calls, 1);
  tick(1000);
  assert.equal(calls, 1);
});

test("Bridge progress cancels the pending expiry and starts the next normal output window", (t) => {
  const tick = clock(t);
  const controller = new AbortController();
  const watch = watchProgress(controller);
  tick(timeoutMs, timeoutMs + 500);
  assert.equal(controller.signal.aborted, false);
  watch.progress();
  tick(timeoutMs - 1);
  assert.equal(controller.signal.aborted, false);
  tick(1);
  assert.equal(controller.signal.reason.code, "agent_bridge_no_progress");
  watch.pause();
});
