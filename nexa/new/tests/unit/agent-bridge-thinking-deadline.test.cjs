"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  watchProgress,
  firstOutputBudgetMs,
} = require("../../src/mitm/_internal/claudeProgress.cjs");
const { protectStream } = require("../../src/mitm/_internal/claudeRecovery.cjs");
const { bufferAnthropicMessage } = require("../../src/mitm/_internal/anthropicBuffered.cjs");
const start = {
  type: "message_start",
  message: { type: "message", id: "msg_reasoning", role: "assistant", content: [] },
};
const xHigh = { model: "agy/gemini-4-neon-xhigh" };

test("explicit model effort gets a bounded first-output window once a message actually starts", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(firstOutputBudgetMs(xHigh), 300_000);
  assert.equal(firstOutputBudgetMs({ ...xHigh, output_config: { effort: "low" } }), 300_000);
  assert.equal(firstOutputBudgetMs({ ...xHigh, reasoningEffortOverride: "low" }), 120_000);
  assert.equal(firstOutputBudgetMs({ model: "agy/gemini-4-neon-high" }), 180_000);
  assert.equal(
    firstOutputBudgetMs({ model: "other/future", reasoning: { effort: "xhigh" } }),
    300_000
  );
  assert.equal(firstOutputBudgetMs({ model: "other/highway" }), 120_000);
  const ctrl = new AbortController();
  const watch = watchProgress(ctrl, firstOutputBudgetMs(xHigh));
  watch.headersReceived();
  watch.messageStarted(start);
  t.mock.timers.tick(121_000);
  assert.equal(ctrl.signal.aborted, false);
  watch.messageStarted(start);
  t.mock.timers.tick(179_000);
  assert.equal(watch.error?.code, "agent_bridge_no_progress");
  assert.match(watch.error.message, /300s/);
});

test("unstarted and malformed reasoning replies retain the normal silence deadline", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const watch = watchProgress(controller, firstOutputBudgetMs(xHigh));
  watch.headersReceived();
  for (const event of [{ type: "ping" }, { type: "message_start", message: {} }])
    watch.messageStarted(event);
  t.mock.timers.tick(120_000);
  assert.equal(watch.error?.statusCode, 504);
  assert.match(watch.error.message, /120s/);
});

test("real output restores the standard idle period and a repeated start cannot extend it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const watch = watchProgress(controller, firstOutputBudgetMs(xHigh));
  watch.messageStarted(start);
  t.mock.timers.tick(121_000);
  watch.progress();
  watch.messageStarted(start);
  t.mock.timers.tick(120_000);
  assert.match(watch.error.message, /120s/);
});

test("streamed and buffered routes both recognize the upstream start envelope", async () => {
  const events = [
    start,
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
  const wire = events
    .map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n")
    .join("");
  const starts = [];
  const watch = {
    messageStarted(e) {
      if (e?.type === "message_start") starts.push(e.message.id);
    },
    progress() {},
  };
  const buffered = await bufferAnthropicMessage(
    new Response(wire, { headers: { "content-type": "text/event-stream" } }),
    { watch }
  );
  assert.equal(buffered.content[0].text, "OK");
  const pass = [];
  for await (const frame of protectStream(
    new Response(wire).body.getReader(),
    null,
    () => {},
    watch
  ))
    pass.push(frame);
  assert.equal(Buffer.concat(pass).toString(), wire);
  assert.deepEqual(starts, ["msg_reasoning", "msg_reasoning"]);
});

test("a configured operator deadline takes precedence over the model tier", () => {
  const file = require.resolve("../../src/mitm/_internal/claudeProgress.cjs");
  const oldModule = require.cache[file];
  const previous = process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS;
  try {
    process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS = "2500";
    delete require.cache[file];
    assert.equal(require(file).firstOutputBudgetMs(xHigh), 2500);
    assert.equal(require(file).startupBudgetMs(3_080_137), 2500);
  } finally {
    require.cache[file] = oldModule;
    if (previous === undefined) delete process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS;
    else process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS = previous;
  }
});

test("large Bridge turns have one bounded first-output allowance after successful router headers", t => {
  const { startupBudgetMs } = require("../../src/mitm/_internal/claudeProgress.cjs");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const tick = ms => { clock += ms; t.mock.timers.tick(ms); };
  assert.equal(startupBudgetMs(250_000), 120_000);
  assert.equal(startupBudgetMs(250_001), 140_000);
  assert.equal(startupBudgetMs(750_000), 140_000);
  assert.equal(startupBudgetMs(750_001), 165_000);
  assert.equal(startupBudgetMs(1024 * 1024), 165_000);
  const watch = watchProgress(new AbortController(), 180_000, startupBudgetMs(3_080_137));
  tick(45_000);
  watch.headersReceived(true);
  assert.equal(watch.forwardStartupPings, true);
  tick(80_000);
  assert.equal(watch.error, undefined);
  watch.headersReceived(true);
  watch.messageStarted(start);
  tick(54_999);
  assert.equal(watch.error, undefined);
  tick(1);
  assert.match(watch.error.message, /180s/);
});

test("a large turn with no router headers keeps its normal first watchdog", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const watch = watchProgress(new AbortController(), 180_000, 165_000);
  t.mock.timers.tick(120_000);
  assert.equal(watch.error.statusCode, 504);
  assert.match(watch.error.message, /router response headers/);
});

test("only large accepted streams relay startup pings and ping-only EOF fails explicitly", async () => {
  const ping = 'event: ping\ndata: {"type":"ping"}\n\n';
  const source = new Response(ping).body.getReader();
  const seen = [];
  const failures = [];
  for await (const frame of protectStream(source, null, (...args) => failures.push(args),
    { forwardStartupPings: true, progress() { assert.fail("ping counted as model output"); } }, false)) {
    seen.push(frame.toString());
  }
  assert.equal(seen[0], ping);
  assert.equal(seen.length, 2);
  assert.match(seen[1], /agent_bridge_incomplete_response/);
  assert.equal(failures.length, 1);
  assert.equal(failures[0][1], true);
});

test("router pings never renew a large turn's absolute startup deadline", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const watch = watchProgress(new AbortController(), 300_000, 165_000);
  watch.headersReceived(true);
  for (let n=0; n<5; n++) {
    watch.messageStarted({type:"ping"});
    watch.headersReceived(true);
    t.mock.timers.tick(32_000);
    assert.equal(watch.error, undefined);
  }
  t.mock.timers.tick(5_000);
  assert.equal(watch.error.statusCode, 504);
  assert.match(watch.error.message, /165s/);
});

test("an unsuccessful router response receives no long-body grace or startup pings", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const watch = watchProgress(new AbortController(), 180_000, 165_000);
  watch.headersReceived(false);
  assert.equal(watch.forwardStartupPings, false);
  t.mock.timers.tick(120_000);
  assert.equal(watch.error.statusCode, 504);
});

test("native large turns get the complete prefill window after slow router acceptance", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const tick = ms => { now += ms; t.mock.timers.tick(ms); };
  const controller = new AbortController();
  const watch = watchProgress(controller, 180_000, 165_000, 120_000);
  tick(79_286);
  watch.headersReceived(true);
  tick(85_714);
  assert.equal(controller.signal.aborted, false);
  watch.headersReceived(true);
  watch.messageStarted({ type: "ping" });
  tick(79_285);
  assert.equal(controller.signal.aborted, false);
  tick(1);
  assert.equal(watch.error?.statusCode, 504);
  assert.match(watch.error.message, /165s/);
  assert.match(watch.error.message, /79286ms/);
});

test("a late native header cannot grant more than one router deadline", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const watch = watchProgress(new AbortController(), 180_000, 165_000, 120_000);
  // An overloaded event loop can deliver a ready socket before its overdue timer.
  now = 128_000;
  watch.headersReceived(true);
  now += 156_999;
  t.mock.timers.tick(156_999);
  assert.equal(watch.error, undefined);
  now++;
  t.mock.timers.tick(1);
  assert.equal(watch.error?.statusCode, 504);
});

test("after slow router acceptance a native tool result restores the normal stall timer", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const tick = ms => { now += ms; t.mock.timers.tick(ms); };
  const watch = watchProgress(new AbortController(), 180_000, 165_000, 120_000);
  tick(70_000);
  watch.headersReceived(true);
  tick(150_000);
  watch.messageStarted(start);
  tick(29_999);
  assert.equal(watch.error, undefined);
  watch.progress();
  watch.messageStarted(start);
  watch.headersReceived(true);
  tick(119_999);
  assert.equal(watch.error, undefined);
  tick(1);
  assert.match(watch.error.message, /120s while waiting for the next model output/);
});
