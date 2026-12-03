import assert from "node:assert/strict";
import test from "node:test";
import { createSSEStream } from "../../open-sse/utils/stream.ts";

import { createStreamController, pipeWithDisconnect } from "../../open-sse/utils/streamHandler.ts";

const partial = {
  response: { candidates: [{ content: { role: "model", parts: [{ text: "partial answer" }] } }] },
};

async function consume(responses: unknown[], tail = "\n\n", requireGeminiTerminal = true) {
  const statuses: number[] = [];
  const transform = createSSEStream({
    mode: "translate",
    sourceFormat: "claude",
    targetFormat: "antigravity",
    model: "gemini-4-neon-high",
    provider: "antigravity",
    requireGeminiTerminal,
    onComplete: (value) => {
      statuses.push(value.status);
    },
  });
  const bytes = responses.map((o) => "data: " + JSON.stringify(o)).join("\n\n") + tail;
  const connection = createStreamController({ clientResponseFormat: "claude" });
  const downstream = pipeWithDisconnect(new Response(bytes), transform, connection, {
    stallTimeoutMs: 0,
    activeTimeoutMs: 0,
  });
  const text = await new Response(downstream).text();
  return { text, statuses };
}

test("raw Gemini EOF after partial output cannot become a successful child completion", async () => {
  const { text, statuses } = await consume([partial]);
  assert.match(text, /partial answer/);
  assert.match(text, /event: error/);
  assert.doesNotMatch(text, /event: message_stop/);
  assert.deepEqual(statuses, [502]);
});

test("genuine Gemini STOP and MAX_TOKENS survive, including an unterminated final SSE line", async () => {
  for (const [reason, expected] of [
    ["STOP", "end_turn"],
    ["MAX_TOKENS", "max_tokens"],
  ]) {
    const { text, statuses } = await consume(
      [partial, { response: { candidates: [{ finishReason: reason }] } }],
      ""
    );
    assert.match(text, new RegExp(expected));
    assert.match(text, /event: message_stop/);
    assert.doesNotMatch(text, /event: error/);
    assert.deepEqual(statuses, [200]);
  }
});

test("the same partial stream through a regular Claude route keeps its legacy truncation semantics", async () => {
  const { text } = await consume([partial], "\n\n", false);
  assert.match(text, /max_tokens/);
  assert.match(text, /event: message_stop/);
});

test("Gemini prompt blocking is a completed provider refusal", async () => {
  const { text, statuses } = await consume([
    { response: { promptFeedback: { blockReason: "SAFETY" } } },
  ]);
  assert.doesNotMatch(text, /incomplete_upstream_stream/);
  assert.deepEqual(statuses, [200]);
});
