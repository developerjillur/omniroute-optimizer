import assert from "node:assert/strict";
import test from "node:test";
import { createSSEStream } from "../../open-sse/utils/stream.ts";
import { FORMATS } from "../../open-sse/translator/formats.ts";

const name = "lookup";
const chatTool = {
  index: 0,
  id: "call_x",
  type: "function",
  function: { name, arguments: "{}" },
};
const chat = (delta) => ({
  id: "chatcmpl_A",
  object: "chat.completion.chunk",
  choices: [
    { index: 0, delta, finish_reason: delta.tool_calls ? null : "tool_calls" },
  ],
});
const start = {
  type: "message_start",
  message: {
    id: "msg_a",
    type: "message",
    role: "assistant",
    model: "claude",
    content: [],
    usage: { input_tokens: 1, output_tokens: 0 },
  },
};
const claudeFinish = [
  {
    type: "message_delta",
    delta: { stop_reason: "tool_use" },
    usage: { output_tokens: 5 },
  },
  { type: "message_stop" },
];

async function collect(format, frames, t) {
  const spy = t.mock.method(console, "warn", () => {});
  const data =
    frames
      .map(
        (body) =>
          (body.type ? "event: " + body.type + "\n" : "") +
          "data: " +
          JSON.stringify(body) +
          "\n\n",
      )
      .join("") + (format === FORMATS.OPENAI ? "data: [DONE]\n\n" : "");
  let completed;
  await new Response(
    new Response(data).body.pipeThrough(
      createSSEStream({
        mode: "passthrough",
        sourceFormat: format,
        targetFormat: format,
        provider: "local",
        model: "local-test",
        body: { tools: [{ name, input_schema: { type: "object" } }] },
        onComplete: (result) => {
          completed = result;
        },
      }),
    ),
  ).text();
  assert.ok(completed, "normal onComplete path ran");
  return spy.mock.calls
    .map((c) => String(c.arguments[0]))
    .filter((s) => /tool_calls completion|tool completion/i.test(s));
}

test("native tool-only turns are useful output in passthrough diagnostics", async (t) => {
  const logs = await collect(
    FORMATS.CLAUDE,
    [
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_1", name, input: {} },
      },
      { type: "content_block_stop", index: 0 },
      ...claudeFinish,
    ],
    t,
  );
  assert.deepEqual(logs, []);
});
test("chat tool-only turns are useful output in passthrough diagnostics", async (t) => {
  const logs = await collect(
    FORMATS.OPENAI,
    [chat({ tool_calls: [chatTool] }), chat({})],
    t,
  );
  assert.deepEqual(logs, []);
});
test("a tool finish with no actual call still produces a diagnostic", async (t) => {
  const logs = await collect(FORMATS.OPENAI, [chat({})], t);
  assert.equal(logs.length, 1);
});
