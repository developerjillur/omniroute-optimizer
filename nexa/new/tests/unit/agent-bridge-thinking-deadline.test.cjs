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
  } finally {
    require.cache[file] = oldModule;
    if (previous === undefined) delete process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS;
    else process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS = previous;
  }
});
