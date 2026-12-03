"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  recoveryFor,
  interruptBody,
  protectStream,
  readCompleteJson,
} = require("../../src/mitm/_internal/claudeRecovery.cjs");

const body = {
  model: "agy/gemini-4-neon-high",
  messages: [
    {
      role: "assistant",
      content: [
        { type: "tool_use", name: "Write", id: "tool_a", input: { content: "private notes" } },
        { type: "tool_use", name: "Bash", id: "tool_b", input: { command: "private command" } },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "tool_a", content: "private result" },
        { type: "tool_result", tool_use_id: "tool_b", is_error: true, content: "private failure" },
      ],
    },
  ],
};

function checkpoint(data = body) {
  return recoveryFor("claude-code", "/v1/messages?beta=true", data, "a_fixture");
}

function wire(type, data) {
  return "event: " + type + "\ndata: " + JSON.stringify(data || { type }) + "\n\n";
}

function stream(chunks, error) {
  return new ReadableStream({
    async pull(controller) {
      if (chunks.length) controller.enqueue(Buffer.from(chunks.shift()));
      else if (error) controller.error(error);
      else controller.close();
    },
  });
}

async function collect(input, failure = () => {}) {
  let text = "";
  const reader = input.getReader();
  try {
    for await (const frame of protectStream(reader, checkpoint(), failure))
      text += Buffer.from(frame).toString();
  } finally {
    reader.releaseLock();
  }
  return text;
}

test("recovery applies to routed Claude child messages across model families", () => {
  assert.ok(checkpoint());
  assert.equal(recoveryFor("claude-code", "/v1/messages", body), null);
  assert.equal(recoveryFor("claude-code", "/v1/messages", body, "private/path"), null);
  assert.ok(checkpoint({ ...body, model: "agy/gemini-4-carbon-high" }));
  for (const model of ["codex/gpt-6.1-sol", "openai/gpt-4o", "agy/gemini-4-neon-xhigh", "custom-future/any-chat", "local-combo"]) {
    const result = checkpoint({ ...body, model });
    assert.ok(result, model);
    assert.match(interruptBody(result).error.message, /Write.*tool_a/);
  }
  for (const args of [
    ["kiro", "/v1/messages", body],
    ["claude-code", "/v1/messages", { ...body, model: "anthropic/claude-opus-5" }],
    ["claude-code", "/v1/messages", { ...body, model: "claude-fable-5" }],
    ["claude-code", "/v1/messages", { ...body, model: "" }],
    ["claude-code", "/v1/messages/count_tokens", body],
    ["claude-code", "/v1/messages", { ...body, model: "cc/claude-fable-5" }],
  ])
    assert.equal(recoveryFor(...args, "a_fixture"), null);
});

test("an interrupted request reports only acknowledged client actions", () => {
  const result = interruptBody(checkpoint());
  assert.equal(result.type, "error");
  assert.match(result.error.message, /Write.*tool_a/);
  assert.match(result.error.message, /failed.*Bash.*tool_b/i);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.match(result.error.message, /Resume agent a_fixture/);
  const noResult = checkpoint({ ...body, messages: [body.messages[0]] });
  assert.match(interruptBody(noResult).error.message, /no confirmed/i);
});

test("isolated parallel histories cannot supply each other's checkpoint", () => {
  const separate = checkpoint({
    ...body,
    messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "tool_a" }] }],
  });
  assert.match(interruptBody(separate).error.message, /no confirmed/i);
  assert.doesNotMatch(interruptBody(separate).error.message, /Write/);
});

test("intact events survive awkward UTF-8 and CRLF chunk boundaries", async () => {
  const expected = (
    wire("message_start") +
    wire("content_block_delta", { type: "content_block_delta", delta: { text: "বাংলা" } }) +
    wire("message_stop")
  ).replaceAll("\n", "\r\n");
  const chunks = [...Buffer.from(expected)].map((b) => Buffer.from([b]));
  assert.equal(await collect(stream(chunks)), expected);
});

test("EOF, socket reset mid-frame and upstream SSE errors terminate as native errors", async () => {
  const prefix = wire("message_start");
  for (const [chunks, error] of [
    [[prefix], null],
    [[prefix, 'event: content_block_delta\ndata: {"'], Error("private upstream")],
    [
      [prefix, wire("error", { type: "error", error: { type: "api_error", message: "failure" } })],
      null,
    ],
  ]) {
    let calls = 0;
    const text = await collect(stream(chunks, error), () => calls++);
    assert.ok(text.startsWith(prefix));
    assert.match(text, /event: error/);
    assert.match(text, /tool_a/);
    assert.doesNotMatch(text, /event: message_stop|event: content_block_delta|private upstream/);
    assert.equal(calls, 1);
  }
});

test("buffered child replies preserve complete JSON and reject truncated JSON before headers", async () => {
  const valid =
    '{"type":"message","role":"assistant","id":"provider-id","content":[],"stop_reason":"max_tokens"}';
  assert.equal((await readCompleteJson(new Response(stream([valid])))).toString(), valid);
  for (const response of [
    new Response(stream(["{"])),
    new Response(stream(['{"role":"assistant","content":[]}'])),
    new Response(stream(["{"], Error("private cause"))),
  ]) {
    await assert.rejects(readCompleteJson(response), {
      code: "agent_bridge_incomplete_response",
      statusCode: 502,
    });
  }
});
