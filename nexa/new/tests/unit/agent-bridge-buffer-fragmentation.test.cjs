"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { bufferAnthropicMessage } = require("../../src/mitm/_internal/anthropicBuffered.cjs");

test("a large buffered tool frame split across many reads is inspected once", async (t) => {
  const content = "বাংলা \uD83D\uDE03 ".repeat(22000);
  const input = { content };
  const events = [
    {
      type: "message_start",
      message: { id: "msg_fragmented", type: "message", role: "assistant", content: [] },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "tool_fixture", name: "Write", input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" } },
    { type: "message_stop" },
  ];
  const bytes = Buffer.from(
    events.map((e) => "event: " + e.type + "\r\ndata: " + JSON.stringify(e) + "\r\n\r\n").join("")
  );
  let offset = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + 257));
      offset += 257;
    },
  });
  let searched = 0;
  const search = String.prototype.search;
  t.mock.method(String.prototype, "search", function (pattern) {
    if (pattern instanceof RegExp && pattern.source === /\r?\n\r?\n/.source)
      searched += this.length;
    return search.call(this, pattern);
  });
  const at = performance.now();
  const msg = await bufferAnthropicMessage(
    new Response(body, { headers: { "content-type": "text/event-stream" } })
  );
  t.diagnostic(
    JSON.stringify({ bytes: bytes.length, searched, ms: Math.round(performance.now() - at) })
  );
  assert.equal(msg.stop_reason, "tool_use");
  assert.deepEqual(msg.content[0].input, input);
  assert.ok(
    searched <= 3 * bytes.length,
    "rescanned already buffered input looking for a frame boundary"
  );
});
