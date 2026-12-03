"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepare } = require("../../src/mitm/_internal/claudeStreamFallback.cjs");
const req = { url: "/v1/messages?beta=true", headers: { "x-claude-code-session-id": "s", "x-api-key": "fixture" } };
const original = { model: "cc/fable", messages: [{ role: "user", content: "same turn" }], stream: true, max_tokens: 16384, "0": "extension field" };
const fallback = { ...original, stream: false, max_tokens: 8192 };
function make(body, request = req) { return prepare(body, true, request, "claude-fable-5-2"); }

test("only the matching immediate buffered fallback consumes a timed-out stream receipt", () => {
  const stream = make(original);
  assert.deepEqual(JSON.parse(stream.wire), original);
  stream.remember("Fixture timeout");
  for (const body of [{ ...fallback, model: "cc/other" }, { ...fallback, tools: [] }, { ...fallback, messages: [] }, { ...fallback, max_tokens: 32768 }, { ...fallback, "0": "other" }])
    assert.doesNotThrow(() => make(body));
  for (const headers of [{ "x-claude-code-agent-id": "child" }, { "x-api-key": "other" }, { "x-claude-code-session-id": "another" }])
    assert.doesNotThrow(() => make(fallback, { ...req, headers: { ...req.headers, ...headers } }));
  assert.throws(() => make(fallback), { code: "agent_bridge_no_progress", statusCode: 504, retryable: false });
  assert.deepEqual(JSON.parse(make(fallback).wire), { ...fallback, stream: true });
});

test("expired receipts, sessions without an ID and ordinary streamed retries can proceed", t => {
  let now = 50;
  t.mock.method(performance, "now", () => now);
  make(original).remember("Fixture timeout");
  assert.doesNotThrow(() => make(original));
  now += 31_000;
  assert.doesNotThrow(() => make(fallback));
  assert.equal(make(original, { ...req, headers: {} }).remember, undefined);
});
