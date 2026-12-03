import test from "node:test";
import assert from "node:assert/strict";
import { openaiToClaudeResponse } from "../../open-sse/translator/response/openai-to-claude.ts";

function translate(fragments, finish = "tool_calls") {
  const state = { toolCalls: new Map() };
  const events = [];
  for (const delta of fragments) {
    events.push(
      ...(openaiToClaudeResponse(
        {
          id: "chatcmpl-fixture",
          model: "local-model",
          choices: [{ index: 0, delta, finish_reason: null }],
        },
        state,
      ) || []),
    );
  }
  events.push(
    ...(openaiToClaudeResponse(
      {
        id: "chatcmpl-fixture",
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
      },
      state,
    ) || []),
  );
  events.push(...(openaiToClaudeResponse(null, state) || []));
  return { events, state };
}

test("keep arguments held after a provider id until the declared tool name arrives", () => {
  const { events } = translate([
    {
      tool_calls: [
        { index: 0, id: "call_A", function: { arguments: '{"key":' } },
      ],
    },
    {
      tool_calls: [
        { index: 0, function: { name: "lookup", arguments: '"v"}' } },
      ],
    },
  ]);
  const tools = events.filter((e) => e.content_block?.type === "tool_use");
  assert.deepEqual(
    tools.map((e) => [e.content_block.name, e.content_block.id]),
    [["lookup", "call_A"]],
  );
  assert.deepEqual(
    JSON.parse(
      events
        .filter((e) => e.delta?.type === "input_json_delta")
        .map((e) => e.delta.partial_json)
        .join(""),
    ),
    { key: "v" },
  );
  assert.equal(
    events.find((e) => e.type === "message_delta").delta.stop_reason,
    "tool_use",
  );
});

test("a name that never arrives fails the turn without dispatching an empty tool", () => {
  const { events, state } = translate([
    { tool_calls: [{ index: 0, id: "call_A", function: { arguments: "{}" } }] },
  ]);
  assert.equal(
    events.some((e) => e.content_block?.type === "tool_use"),
    false,
  );
  assert.equal(events.at(-1).type, "error");
  assert.equal(
    events.some((e) => e.type === "message_stop"),
    false,
  );
  assert.equal(state.upstreamError?.status, 502);
});

test("legacy Chat Completions function-call deltas produce one usable Claude tool", () => {
  const { events } = translate(
    [
      { function_call: { name: "lookup", arguments: "" } },
      { function_call: { arguments: '{"q":"a"}' } },
    ],
    "function_call",
  );
  const tools = events.filter((e) => e.content_block?.type === "tool_use");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].content_block.name, "lookup");
  assert.ok(tools[0].content_block.id);
  assert.deepEqual(
    JSON.parse(
      events
        .filter((e) => e.delta?.type === "input_json_delta")
        .map((e) => e.delta.partial_json)
        .join(""),
    ),
    { q: "a" },
  );
});

test("distinct upstream ids still address distinct Claude tools after sanitization", () => {
  const { events } = translate([
    {
      tool_calls: [
        {
          index: 0,
          id: "tool:a",
          function: { name: "lookup", arguments: '{"q":1}' },
        },
        {
          index: 1,
          id: "tool/a",
          function: { name: "lookup", arguments: '{"q":2}' },
        },
      ],
    },
  ]);
  const tools = events
    .filter((e) => e.content_block?.type === "tool_use")
    .map((e) => e.content_block.id);
  assert.equal(tools.length, 2);
  assert.equal(new Set(tools).size, 2);
  assert.equal(tools[0], "tool_a");
});

test("refusal or token limit never creates an unnamed tool block", () => {
  for (const [reason, expected] of [
    ["content_filter", "refusal"],
    ["length", "max_tokens"],
  ]) {
    const { events } = translate(
      [
        {
          tool_calls: [
            { index: 0, id: "call_A", function: { arguments: "{" } },
          ],
        },
      ],
      reason,
    );
    assert.equal(
      events.some((e) => e.content_block?.type === "tool_use"),
      false,
    );
    assert.equal(
      events.find((e) => e.type === "message_delta").delta.stop_reason,
      expected,
    );
  }
});
