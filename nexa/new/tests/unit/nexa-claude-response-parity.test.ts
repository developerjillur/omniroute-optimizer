import assert from "node:assert/strict";
import test from "node:test";
import { translateNonStreamingResponse } from "../../open-sse/handlers/responseTranslator.ts";
import { classifyCallLogError, toStoredErrorType } from "../../src/lib/usage/callLogs/format.ts";
import { classifyProviderError } from "../../open-sse/services/errorClassifier.ts";

function translate(message: Record<string, unknown>, reason = "stop") {
  return translateNonStreamingResponse(
    { object: "chat.completion", choices: [{ message, finish_reason: reason }] },
    "openai",
    "claude"
  ) as { content: Array<Record<string, unknown>>; stop_reason: string };
}

test("buffered public text parts keep order beside a native tool", () => {
  const { content, stop_reason } = translate(
    {
      content: [
        { type: "text", text: "first" },
        { type: "reasoning", text: "private" },
        { type: "text", text: "second" },
      ],
      tool_calls: [
        {
          type: "function",
          id: "call_x",
          function: { name: "Read", arguments: '{"file_path":"a"}' },
        },
      ],
    },
    "tool_calls"
  );
  assert.deepEqual(content.slice(0, 2), [
    { type: "text", text: "first" },
    { type: "text", text: "second" },
  ]);
  assert.equal(content.length, 3);
  assert.equal(content[2].name, "Read");
  assert.equal(stop_reason, "tool_use");
});

test("filtered completion preserves the refusal and never invents assistant text", () => {
  assert.deepEqual(translate({ content: [], refusal: "Declined." }, "content_filter").content, [
    { type: "text", text: "Declined." },
  ]);
  assert.deepEqual(
    translate({ content: [{ type: "refusal", refusal: "Declined." }] }, "content_filter").content,
    [{ type: "text", text: "Declined." }]
  );
  for (const content of [null, "", [], "   "]) {
    const result = translate({ content }, "content_filter");
    assert.equal(result.stop_reason, "refusal");
    assert.deepEqual(result.content, []);
  }
});

test("known abort, continuation, timeout and request rejections keep journal-only labels", () => {
  const cases = [
    [499, "Request aborted", "client_aborted"],
    [499, "Client disconnected: cancelled", "client_aborted"],
    [
      404,
      "No thread state is available for the requested `previous_message_id` on an eligible owning account.",
      "thread_state_unavailable",
    ],
    [
      404,
      "[404]: No thread state was found for the requested `previous_message_id`. Replay the full conversation.",
      "thread_state_unavailable",
    ],
    [
      400,
      "[400]: The requested `previous_message_id` has already been continued.",
      "thread_already_continued",
    ],
    [408, "[408]: Request timeout", "request_timeout"],
    [
      400,
      "[400]: output_config.effort requires a model that supports per-turn effort; this model does not",
      "request_rejected",
    ],
    [
      400,
      "[400]: The following domains are not accessible to our user agent: [...]",
      "request_rejected",
    ],
    [
      400,
      "[400]: fallback_credit_token: [REDACTED] not belong to this organization",
      "request_rejected",
    ],
    [400, "unknown validation", "unknown"],
    [499, "unrecognized", "unknown"],
  ] as const;
  for (const [status, body, family] of cases) {
    assert.equal(classifyCallLogError(status, body, "claude"), family, body);
    assert.equal(toStoredErrorType(family), family);
    assert.equal(classifyProviderError(status, body, "claude"), null);
  }
  assert.equal(classifyCallLogError(200, "Request aborted", "claude"), null);
});

test("buffered filtered or truncated tool calls cannot execute and repeated IDs run once", () => {
  const read = (id: string) => ({
    id,
    type: "function",
    function: { name: "Read", arguments: '{"file_path":"fixture"}' },
  });
  for (const reason of ["content_filter", "length"]) {
    const { content } = translate({ content: "visible", tool_calls: [read("pending")] }, reason);
    assert.deepEqual(content, [{ type: "text", text: "visible" }]);
  }
  const { content } = translate(
    { content: null, tool_calls: [read("a"), read("a"), read("b")] },
    "tool_calls"
  );
  assert.deepEqual(
    content.map((b) => b.id),
    ["a", "b"]
  );
});

test("different upstream IDs that normalize to the same spelling stay independently addressable", () => {
  const calls = ["a.b", "a/b", "a.b"].map((id) => ({
    id,
    type: "function",
    function: { name: "Read", arguments: "{}" },
  }));
  const { content } = translate({ content: null, tool_calls: calls }, "tool_calls");
  assert.equal(content.length, 2);
  assert.equal(content[0].id, "a_b");
  assert.match(String(content[1].id), /^[a-zA-Z0-9_-]+$/);
  assert.notEqual(content[0].id, content[1].id);
});
