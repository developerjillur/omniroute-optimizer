import test from "node:test";
import assert from "node:assert/strict";
import { createSSEStream } from "../../open-sse/utils/stream.ts";
import { FORMATS } from "../../open-sse/translator/formats.ts";

async function readStream(count) {
  let historyReads = 0;
  const history = { role: "user", content: "কাজ করো camelCase ".repeat(1000) };
  const record = {
    ...history,
    toJSON() {
      historyReads++;
      return history;
    },
  };
  const body = { model: "claude-fable-5", messages: [record], stream: true };
  const frames = [
    {
      type: "message_start",
      message: { id: "msg_probe", type: "message", role: "assistant", content: [] },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ...Array.from({ length: count }, () => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "ok" },
    })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: count } },
    { type: "message_stop" },
  ];
  const wire = frames
    .map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n")
    .join("");
  const output = await new Response(
    new Response(wire).body.pipeThrough(
      createSSEStream({
        mode: "passthrough",
        clientResponseFormat: FORMATS.CLAUDE,
        sourceFormat: FORMATS.CLAUDE,
        targetFormat: FORMATS.CLAUDE,
        provider: "claude",
        model: body.model,
        body,
      })
    )
  ).text();
  assert.equal(output.split('"text_delta"').length - 1, count);
  assert.match(output, /"stop_reason":"end_turn"/);
  assert.doesNotMatch(output, /chat\.completion|data: \[DONE\]/);
  return historyReads;
}

test("additional streamed text deltas do not rescan the unchanged input history", async () => {
  const one = await readStream(1),
    many = await readStream(90);
  assert.equal(
    many,
    one,
    `history serializations for one vs ninety text deltas: ${one} vs ${many}`
  );
});
