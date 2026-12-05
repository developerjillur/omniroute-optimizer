import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isNativeClaudeThreadRequest,
  isNativeClaudeThreadContinuation,
  captureNativeClaudeThreadFields,
  restoreNativeClaudeThreadFields,
  nativeClaudeThreadBeta,
  observeNativeClaudeThreadResponse,
} from "../../open-sse/services/nativeClaudeThread.ts";

test("a sparse continuation keeps the server-owned tool result and system directive", () => {
  const original = {
    thread: { type: "continue", previous_message_id: "msg_fixture_parent" },
    system: [{ type: "text", text: "unchanged", cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_parent", content: "result" }],
      },
      { role: "system", content: [{ type: "text", text: "new directive" }] },
    ],
    tools: [{ name: "Read", input_schema: { type: "object" } }],
  };
  const snapshot = captureNativeClaudeThreadFields(original);
  const transformed: Record<string, unknown> = {
    ...original,
    model: "claude-sonnet-5-5",
    metadata: { user_id: "selected-account" },
    system: [{ type: "text", text: "incorrectly hoisted directive" }],
    messages: [],
    cache_control: { type: "ephemeral", ttl: "1h" },
  };
  restoreNativeClaudeThreadFields(transformed, snapshot);
  assert.deepEqual(transformed.messages, original.messages);
  assert.deepEqual(transformed.system, original.system);
  assert.equal("cache_control" in transformed, false);
  assert.equal(transformed.model, "claude-sonnet-5-5");
  assert.deepEqual(transformed.metadata, { user_id: "selected-account" });
});

test("a native create preserves implicit TTL, automatic cache and native tool schemas", () => {
  const original = {
    thread: { type: "create" },
    cache_control: { type: "ephemeral" },
    system: [{ type: "text", text: "native" }],
    tools: [{ name: "Read", cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: "start" }],
    output_config: { effort: "max" },
  };
  const snapshot = captureNativeClaudeThreadFields(original);
  original.tools[0].name = "mutated";
  const transformed: Record<string, unknown> = { model: "claude-opus-5-5" };
  restoreNativeClaudeThreadFields(transformed, snapshot);
  assert.deepEqual(transformed.cache_control, { type: "ephemeral" });
  assert.equal((transformed.tools as typeof original.tools)[0].name, "Read");
  assert.deepEqual(transformed.output_config, { effort: "max" });
});

test("native beta negotiation stays identical on create and sparse continuation", () => {
  const headers = {
    "Anthropic-Beta":
      "message-threads-2026-08-12,mid-conversation-output-config-2026-07-01,oauth-2025-04-20",
  };
  assert.equal(nativeClaudeThreadBeta(headers), headers["Anthropic-Beta"]);
  assert.equal(
    nativeClaudeThreadBeta({ "anthropic-beta": "message-threads-2026-08-12" }),
    "message-threads-2026-08-12,oauth-2025-04-20"
  );
  assert.equal(nativeClaudeThreadBeta({}), null);
});

test("only an explicit native thread contract bypasses full-history repairs", () => {
  assert.equal(isNativeClaudeThreadRequest({ thread: { type: "create" } }), true);
  assert.equal(
    isNativeClaudeThreadContinuation({
      thread: { type: "continue", previous_message_id: "msg_valid" },
    }),
    true
  );
  assert.equal(
    isNativeClaudeThreadContinuation({ diagnostics: { previous_message_id: "msg_valid" } }),
    false
  );
  assert.equal(isNativeClaudeThreadRequest({ thread: { type: "continue" } }), false);
  assert.equal(isNativeClaudeThreadRequest({ thread: { type: "unknown" } }), false);
});

test("SSE ownership observation forwards exact bytes and handles split frames", async () => {
  const chunks = [
    "event: message_sta",
    'rt\ndata: {"type":"message_start","message":{"id":"msg_owned"}}\n',
    '\nevent: message_delta\ndata: {}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
  ];
  const observed: string[] = [];
  const response = observeNativeClaudeThreadResponse(
    new Response(
      new ReadableStream({
        start(c) {
          chunks.forEach((s) => c.enqueue(new TextEncoder().encode(s)));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream", "x-test": "keep" } }
    ),
    (id) => observed.push(id)
  );
  assert.equal(await response.text(), chunks.join(""));
  assert.deepEqual(observed, ["msg_owned"]);
  assert.equal(response.headers.get("x-test"), "keep");
});

test("ownership observation is bounded and ignores errors and tool ids", async () => {
  const observed: string[] = [];
  for (const response of [
    new Response('{"id":"msg_error"}', { status: 400 }),
    new Response('data: {"type":"content_block_start","content_block":{"id":"toolu_x"}}\n\n', {
      headers: { "content-type": "text/event-stream" },
    }),
    new Response("x".repeat(70_000), { headers: { "content-type": "text/event-stream" } }),
  ])
    await observeNativeClaudeThreadResponse(response, (id) => observed.push(id)).text();
  assert.deepEqual(observed, []);
});

test("non-streaming ownership uses only an Anthropic message id", async () => {
  const observed: string[] = [];
  const response = observeNativeClaudeThreadResponse(
    new Response('{"id":"msg_json","content":[]}'),
    (id) => observed.push(id)
  );
  assert.equal(await response.text(), '{"id":"msg_json","content":[]}');
  assert.deepEqual(observed, ["msg_json"]);
});

test("a large first SSE chunk still records its small message-start envelope", async () => {
  const body =
    'data: {"type":"message_start","message":{"id":"msg_large"}}\n\n' +
    "x".repeat(70_000) +
    '\n\ndata: {"type":"message_stop"}\n\n';
  const ids: string[] = [];
  assert.equal(
    await observeNativeClaudeThreadResponse(
      new Response(body, { headers: { "content-type": "text/event-stream" } }),
      (id) => ids.push(id)
    ).text(),
    body
  );
  assert.deepEqual(ids, ["msg_large"]);
});

test("nested and escaped JSON ids never become a thread owner", async () => {
  const ids: string[] = [];
  const body = JSON.stringify({
    content: [{ id: "msg_nested" }],
    text: '"id":"msg_escaped"',
    id: "msg_root",
  });
  await observeNativeClaudeThreadResponse(new Response(body), (id) => ids.push(id)).text();
  assert.deepEqual(ids, ["msg_root"]);
});

test("thread ownership survives a fragmented delimiter after an oversized tool frame", async () => {
  const start = 'data: {"type":"message_start","message":{"id":"msg_after_tool"}}\n\n';
  const stop = 'data: {"type":"message_stop"}\n\n';
  const tool =
    "data: " +
    JSON.stringify({
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: "ক".repeat(70_000) },
    });
  for (const [left, right] of [
    ["\n", "\n"],
    ["\r", "\n\r\n"],
    ["\r\n", "\r\n"],
    ["\r\n\r", "\n"],
  ]) {
    for (const completed of [true, false]) {
      const chunks = [start, tool + left, right + (completed ? stop : "")];
      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const part of chunks) controller.enqueue(new TextEncoder().encode(part));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } }
      );
      const ids: string[] = [];
      const output = await observeNativeClaudeThreadResponse(response, (id) => ids.push(id)).text();
      assert.equal(output, chunks.join(""));
      assert.deepEqual(ids, completed ? ["msg_after_tool"] : []);
    }
  }
});

test("a large buffered turn records only its complete top-level message ID when it arrives last", async () => {
  const body = JSON.stringify({
    model: "claude-fable-5-2",
    content: [{ id: "msg_tool", type: "text", text: "x".repeat(96_000) + '"id":"msg_embedded"' }],
    unrelated: "id",
    id: "msg_at_the_tail",
  });
  for (const [input, expected] of [
    [body, ["msg_at_the_tail"]],
    [body.slice(0, -1), []],
    [body + "trailing data", []],
    [body.replace(',"id":"msg_at_the_tail"', ""), []],
  ] as const) {
    const ids: string[] = [];
    const bytes = new TextEncoder().encode(input);
    let offset = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(c) {
        if (offset >= bytes.length) return c.close();
        c.enqueue(bytes.subarray(offset, offset + 113));
        offset += 113;
      },
    });
    assert.equal(
      await observeNativeClaudeThreadResponse(new Response(source), (id) => ids.push(id)).text(),
      input
    );
    assert.deepEqual(ids, expected);
  }
});

test("only native continuation recovery reaches buffered clients, without provider-private fields", async () => {
  const { nativeThreadRecoveryResponse } = await import("../../open-sse/services/nativeClaudeThread.ts");
  const request = { thread: { type: "continue", previous_message_id: "msg_fixture" } };
  const message = "Continue from the Thread's most recent response id.";
  const publicError = {
    type: "invalid_request_error", message, details: { error_code: "thread_already_continued" },
  };
  const upstream = {
    type: "error", request_id: "req_fixture", private_blob: "private fixture",
    error: { ...publicError, details: { ...publicError.details, diagnostic: "private fixture" } },
  };
  const response = nativeThreadRecoveryResponse("claude", "claude", request, 400, upstream);
  assert.ok(response);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { type: "error", request_id: "req_fixture", error: publicError });
  assert.equal(nativeThreadRecoveryResponse("antigravity", "claude", request, 400, upstream), null);
  assert.equal(nativeThreadRecoveryResponse("claude", "openai", request, 400, upstream), null);
  assert.equal(nativeThreadRecoveryResponse("claude", "claude", {}, 400, upstream), null);
  assert.equal(nativeThreadRecoveryResponse("claude", "claude", request, 502, upstream), null);
  const unsafe = { ...upstream, error: { ...publicError, message: "Authorization: Bearer fixture-private-token" } };
  assert.equal(nativeThreadRecoveryResponse("claude", "claude", request, 400, unsafe), null);
});
