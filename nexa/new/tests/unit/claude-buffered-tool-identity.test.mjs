import assert from "node:assert/strict";
import test from "node:test";
import { translateNonStreamingResponse } from "../../open-sse/handlers/responseTranslator.ts";
import { FORMATS } from "../../open-sse/translator/formats.ts";

const convert = (message, finish_reason = "tool_calls") =>
  translateNonStreamingResponse(
    { object: "chat.completion", choices: [{ message, finish_reason }] },
    FORMATS.OPENAI,
    FORMATS.CLAUDE,
  );

test("a buffered legacy function call keeps its name, arguments and stop reason", () => {
  const output = convert(
    { function_call: { name: "lookup", arguments: '{"q":"v"}' } },
    "function_call",
  );
  assert.equal(output.stop_reason, "tool_use");
  assert.equal(output.content.length, 1);
  const [tool] = output.content;
  assert.equal(tool.type, "tool_use");
  assert.equal(tool.name, "lookup");
  assert.ok(tool.id);
  assert.deepEqual(tool.input, { q: "v" });
});

test("a buffered nameless tool cannot be dispatched", () => {
  assert.throws(
    () =>
      convert({
        tool_calls: [{ id: "call_A", function: { arguments: "{}" } }],
      }),
    /tool.*name/i,
  );
});

test("buffered refusal ignores a malformed incomplete tool", () => {
  const output = convert(
    {
      refusal: "Cannot continue",
      tool_calls: [{ id: "call_A", function: { arguments: "{" } }],
    },
    "content_filter",
  );
  assert.equal(output.stop_reason, "refusal");
  assert.equal(
    output.content.some((x) => x.type === "tool_use"),
    false,
  );
});
