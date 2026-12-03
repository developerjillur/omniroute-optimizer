import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { setImmediate as nextTurn } from "node:timers/promises";

const { Tiktoken } = createRequire(import.meta.url)("js-tiktoken");
const { POST: countMessages } = await import("../../src/app/api/v1/messages/count_tokens/route.ts");
const { POST: countResponses } =
  await import("../../src/app/api/v1/responses/input_tokens/route.ts");
const text = "The quick fox carries a blue parcel over the river. ".repeat(16);
const parts = Array.from({ length: 500 }, (_, i) => ({ type: "text", text: text + i }));
const routes = [
  [
    "messages",
    countMessages,
    {
      messages: [
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "fixture-id", content: parts }],
        },
      ],
    },
  ],
  [
    "responses",
    countResponses,
    {
      model: "cx/gpt-fixture",
      input: [{ role: "user", content: parts.map((p) => ({ ...p, type: "input_text" })) }],
    },
  ],
];
for (const [name, post, body] of routes) {
  test(name + " token counting serves other event-loop work between content blocks", async (t) => {
    const encode = Tiktoken.prototype.encode;
    let encoded = 0,
      beforeDone = null,
      firstMs = null,
      firstAt;
    t.mock.method(Tiktoken.prototype, "encode", function (...args) {
      if (++encoded === 1) {
        firstAt = performance.now();
        setImmediate(() => {
          beforeDone = encoded;
          firstMs = Math.round(performance.now() - firstAt);
        });
      }
      return encode.apply(this, args);
    });
    const req = new Request("http://localhost/v1/" + name + "/count", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const response = await post(req);
    const answer = await response.json();
    await nextTurn();
    assert.equal(response.status, 200);
    assert.equal(answer.input_tokens, name === "messages" ? 89000 : 89015);
    t.diagnostic(
      JSON.stringify({ name, encoded, beforeDone, firstMs, tokens: answer.input_tokens })
    );
    assert.ok(
      beforeDone > 0 && beforeDone < encoded,
      "all blocks counted before any other event-loop turn"
    );
  });
}

for (const [name, post, body] of routes) {
  test(name + " stops token counting after the caller disconnects", async (t) => {
    const controller = new AbortController();
    const encode = Tiktoken.prototype.encode;
    let encoded = 0;
    t.mock.method(Tiktoken.prototype, "encode", function (...args) {
      if (++encoded === 1) setImmediate(() => controller.abort());
      return encode.apply(this, args);
    });
    const req = new Request("http://localhost/v1/" + name + "/count", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const response = await post(req);
    assert.equal(response.status, 499);
    assert.ok(encoded > 0 && encoded < parts.length);
  });
}
