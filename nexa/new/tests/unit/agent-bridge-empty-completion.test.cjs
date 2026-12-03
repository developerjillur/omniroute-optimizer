"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { protectStream, readCompleteJson } = require("../../src/mitm/_internal/claudeRecovery.cjs");
const child = () => ({
  agentId: "child_fixture",
  lastConfirmed: { tool: "Read", id: "read_once" },
});
const envelope = {
  type: "message_start",
  message: { type: "message", id: "msg_f", role: "assistant", content: [] },
};
const stop = { type: "message_stop" };
const finish = (stop_reason) => ({ type: "message_delta", delta: { stop_reason } });
const start = (content_block) => ({ type: "content_block_start", index: 0, content_block });
const delta = (data) => ({ type: "content_block_delta", index: 0, delta: data });
const frame = (e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n";
async function collect(events, checkpoint, translated = true) {
  const wire = events.map(frame).join("");
  const reader = new Response(wire).body.getReader();
  let output = "",
    failed = 0;
  try {
    for await (const f of protectStream(
      reader,
      checkpoint,
      () => {
        failed++;
      },
      undefined,
      translated
    ))
      output += f.toString();
    return { wire, output, failed };
  } finally {
    reader.releaseLock();
  }
}
test("empty end_turn on a translated child is an explicit interruption with its last completed tool", async () => {
  const result = await collect(
    [
      envelope,
      start({ type: "text", text: "" }),
      delta({ type: "text_delta", text: "  " }),
      finish("end_turn"),
      stop,
    ],
    child
  );
  assert.equal(result.failed, 1);
  assert.match(result.output, /read_once/);
  assert.doesNotMatch(result.output, /event: message_stop|"stop_reason":"end_turn"/);
});
test("a translated parent receives a native error for empty completion or EOF", async () => {
  for (const events of [[envelope, finish("end_turn"), stop], [envelope]]) {
    const r = await collect(events, null);
    assert.equal(r.failed, 1);
    assert.match(r.output, /event: error/);
    assert.doesNotMatch(r.output, /SendMessage|event: message_stop/);
  }
});
test("zero bytes before headers produce a bounded HTTP failure on a translated parent", async () => {
  await assert.rejects(collect([], null), {
    code: "agent_bridge_incomplete_response",
    statusCode: 502,
    retryable: false,
  });
});
test("tool-only, native special stops, nonblank deltas, and new opaque blocks pass byte-for-byte", async () => {
  for (const events of [
    [start({ type: "tool_use", id: "t", name: "Read", input: {} }), finish("tool_use")],
    [delta({ type: "text_delta", text: "বাংলা" }), finish("end_turn")],
    [start({ type: "future_content", payload: "p" }), finish("end_turn")],
    ...["max_tokens", "pause_turn", "refusal", "model_context_window_exceeded"].map((s) => [
      finish(s),
    ]),
  ]) {
    const r = await collect([envelope, ...events, stop], child);
    assert.equal(r.failed, 0);
    assert.equal(r.output, r.wire);
  }
  const native = await collect([envelope, finish("end_turn"), stop], null, false);
  assert.equal(native.output, native.wire);
});
test("buffered translated reply rejects empty end_turn while retaining an empty max_tokens result", async () => {
  const msg = (reason) =>
    new Response(
      JSON.stringify({
        type: "message",
        id: "msg_f",
        role: "assistant",
        content: [],
        stop_reason: reason,
      })
    );
  await assert.rejects(readCompleteJson(msg("end_turn")), {
    code: "agent_bridge_incomplete_response",
    statusCode: 502,
    retryable: false,
  });
  assert.equal(
    JSON.parse((await readCompleteJson(msg("max_tokens"))).toString()).stop_reason,
    "max_tokens"
  );
});

test("opaque identity mappings retain their transport while explicit model redirects validate native outcomes", () => {
  const { isTranslatedMessage } = require("../../src/mitm/_internal/claudeRecovery.cjs");
  const accepts = (source, target) =>
    isTranslatedMessage("claude-code", "/v1/messages", { model: target, messages: [] }, source);
  assert.equal(accepts("unchanged", "unchanged"), false);
  assert.equal(accepts("claude-opus-5", "local-combo"), true);
  assert.equal(accepts("route/model", "route/model"), true);
  assert.equal(accepts("claude-fable-5", "cc/claude-fable-5"), false);
});
