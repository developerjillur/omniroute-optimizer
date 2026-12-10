import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureDir = mkdtempSync(join(tmpdir(), "native-tool-parity-"));
process.env.DATA_DIR = fixtureDir;
// v3.8.55 (#21395) treats gemini-4-* as a thinking Gemini: unsigned tool history becomes context
// text unless the operator opts in to the signature bypass. This fixture has no stored signatures
// and pins the native bypass path (ids, names and results as functionResponse parts).
process.env.ANTIGRAVITY_ALLOW_SIGNATURE_BYPASS = "1";
const { resetDbInstance } = await import("../../src/lib/db/core.ts");
const { AntigravityExecutor } = await import("../../open-sse/executors/antigravity.ts");
const { translateRequest } = await import("../../open-sse/translator/index.ts");
const { parseSSEToGeminiResponse } =
  await import("../../open-sse/handlers/sseParser/geminiResponse.ts");
const { geminiToClaudeResponse } =
  await import("../../open-sse/translator/response/gemini-to-claude.ts");
test.after(() => {
  resetDbInstance();
  rmSync(fixtureDir, { recursive: true, force: true });
});

const model = "gemini-4-neon-xhigh";
const credentials = { projectId: "fixture", connectionId: "fixture-account" };
const executor = new AntigravityExecutor();
const tools = ["Read", "mcp__demo__Count"].map((name) => ({
  name,
  description: name,
  input_schema: { type: "object", properties: { x: { type: "string" } } },
}));
const messages = [
  { role: "user", content: "use both" },
  {
    role: "assistant",
    content: [
      { type: "tool_use", id: "toolu_A", name: "Read", input: { x: "a" } },
      { type: "tool_use", id: "toolu_B", name: "mcp__demo__Count", input: { x: "b" } },
    ],
  },
  {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: "toolu_B",
        is_error: true,
        content: [{ type: "text", text: "B failed" }],
      },
      {
        type: "tool_result",
        tool_use_id: "toolu_A",
        content: [
          { type: "text", text: "A result" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
        ],
      },
    ],
  },
];
const original = { model, max_tokens: 3072, messages, tools };
type Request = {
  toolConfig: { functionCallingConfig: object };
  contents: {
    parts: {
      functionResponse?: { id: string; name: string; response: { result: string } };
      inlineData?: { data: string };
    }[];
  }[];
};
async function outgoing(choice: object, stream = true) {
  const envelope = translateRequest(
    "claude",
    "antigravity",
    model,
    { ...original, tool_choice: choice },
    stream,
    credentials,
    "agy"
  );
  const result = await executor.transformRequest(model, envelope, stream, credentials);
  assert.ok(!(result instanceof Response));
  return result.request as Request;
}
test("selected Gemini connection enforces Claude's none, any and named tool on both stream modes", async () => {
  for (const stream of [true, false]) {
    assert.deepEqual((await outgoing({ type: "none" }, stream)).toolConfig.functionCallingConfig, {
      mode: "NONE",
    });
    assert.deepEqual((await outgoing({ type: "any" }, stream)).toolConfig.functionCallingConfig, {
      mode: "ANY",
    });
    assert.deepEqual(
      (await outgoing({ type: "tool", name: "mcp__demo__Count" }, stream)).toolConfig
        .functionCallingConfig,
      { mode: "ANY", allowedFunctionNames: ["mcp_demo_Count"] }
    );
    assert.deepEqual((await outgoing({ type: "auto" }, stream)).toolConfig.functionCallingConfig, {
      mode: "VALIDATED",
    });
  }
});
test("reversed parallel tool result IDs, image, and errors survive the Gemini and Codex request boundary", async () => {
  const agy = await outgoing({ type: "auto" });
  const parts = agy.contents.at(-1)!.parts;
  assert.deepEqual(
    parts.flatMap((p) =>
      p.functionResponse
        ? [[p.functionResponse.id, p.functionResponse.name, p.functionResponse.response.result]]
        : []
    ),
    [
      ["toolu_A", "Read", "A result"],
      ["toolu_B", "mcp_demo_Count", "[tool_error: true]\nB failed"],
    ]
  );
  assert.equal(parts.find((p) => p.inlineData)?.inlineData?.data, "AQID");
  const codex = translateRequest(
    "claude",
    "openai-responses",
    "gpt-6.1",
    {
      ...original,
      tool_choice: { type: "tool", name: "mcp__demo__Count", disable_parallel_tool_use: true },
    },
    true,
    credentials,
    "codex"
  );
  assert.deepEqual(codex.tool_choice, { type: "function", name: "mcp__demo__Count" });
  assert.equal(codex.parallel_tool_calls, false);
  const items = codex.input as {
    type: string;
    call_id: string;
    output?: string;
    content?: { type: string; image_url?: string }[];
  }[];
  assert.deepEqual(
    items.filter((x) => x.type === "function_call_output").map((x) => [x.call_id, x.output]),
    [
      ["toolu_A", "A result"],
      ["toolu_B", "[tool_error: true]\nB failed"],
    ]
  );
  assert.ok(
    items.some((item) =>
      item.content?.some(
        (part) => part.type === "input_image" && part.image_url === "data:image/png;base64,AQID"
      )
    )
  );
});
function candidate(...parts: object[]) {
  return { response: { candidates: [{ content: { parts } }] } };
}
function finish(reason: string) {
  return { response: { candidates: [{ finishReason: reason }] } };
}
function call(id: string | undefined, value: string) {
  return { functionCall: { id, name: "Read", args: { value } } };
}
const frames = [
  candidate(call("r1", "one"), call("r2", "two")),
  candidate(call("r1", "one"), call(undefined, "three"), call(undefined, "four")),
  finish("STOP"),
];
const wire = (entries: object[]) =>
  entries.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("");
type Completion = {
  choices: {
    message: { content: unknown; tool_calls?: { id: string; function: { arguments: string } }[] };
    finish_reason: string;
  }[];
};
test("native Gemini stream does not execute the same ID twice and keeps both ID-less calls", () => {
  const state = {};
  const events = frames.flatMap((frame) => geminiToClaudeResponse(frame, state) ?? []);
  const calls = events.filter((event) => event.content_block?.type === "tool_use");
  assert.equal(calls.length, 4);
  assert.deepEqual(
    calls.slice(0, 2).map((event) => event.content_block.id),
    ["r1", "r2"]
  );
  assert.equal(new Set(calls.map((event) => event.content_block.id)).size, 4);
  assert.deepEqual(
    events
      .filter((event) => event.delta?.type === "input_json_delta")
      .map((event) => JSON.parse(event.delta.partial_json).value),
    ["one", "two", "three", "four"]
  );
});
test("both buffered Gemini paths deliver each identified native tool call once", async () => {
  const stream = wire(frames);
  const exec = await executor.collectStreamToResponse(
    new Response(stream),
    model,
    "http://fixture",
    {},
    {}
  );
  for (const body of [
    await exec.response.json(),
    parseSSEToGeminiResponse(stream, model),
  ] as Completion[]) {
    const calls = body.choices[0].message.tool_calls!;
    assert.equal(body.choices[0].finish_reason, "tool_calls");
    assert.equal(new Set(calls.map((x) => x.id)).size, 4);
    assert.deepEqual(
      calls.map((x) => JSON.parse(x.function.arguments).value),
      ["one", "two", "three", "four"]
    );
  }
});
test("budget and filter terminals can end buffered Gemini before content; absent evidence, normal stop, and incomplete frames remain empty", () => {
  for (const [reason, canonical] of [
    ["MAX_TOKENS", "length"],
    ["SAFETY", "content_filter"],
    ["RECITATION", "content_filter"],
  ]) {
    const parsed = parseSSEToGeminiResponse(wire([finish(reason)]), model) as Completion | null;
    assert.equal(parsed?.choices[0].finish_reason, canonical);
    assert.equal(parsed?.choices[0].message.content, null);
  }
  for (const data of [
    "",
    "data: [DONE]\n\n",
    wire([finish("STOP")]),
    wire([finish("UNKNOWN")]),
    wire([candidate({ thought: true, text: "not an answer" })]),
  ]) {
    assert.equal(parseSSEToGeminiResponse(data, model), null);
  }
});
test("buffered safety termination preserves public text, discards provisional calls and survives later chunks", async () => {
  const stream = wire([
    candidate(
      { text: "visible prefix" },
      { thought: true, text: "private" },
      call("r1", "withheld")
    ),
    finish("SAFETY"),
    candidate(call("r2", "late")),
    finish("STOP"),
  ]);
  const exec = await executor.collectStreamToResponse(
    new Response(stream),
    model,
    "http://fixture",
    {},
    {}
  );
  for (const body of [
    await exec.response.json(),
    parseSSEToGeminiResponse(stream, model),
  ] as Completion[]) {
    const choice = body.choices[0];
    assert.equal(choice.finish_reason, "content_filter");
    assert.equal(choice.message.content, "visible prefix");
    assert.equal(choice.message.tool_calls, undefined);
  }
});

test("candidate-less prompt blocks end all three Gemini paths without a tool or visible synthetic reply", async () => {
  const blocked = { response: { promptFeedback: { blockReason: "PROHIBITED_CONTENT" } } };
  const events = geminiToClaudeResponse(blocked, {})!;
  assert.equal(events.find((e) => e.type === "message_delta")?.delta.stop_reason, "refusal");
  assert.ok(!events.some((e) => e.type === "content_block_start"));
  const data = wire([blocked]);
  const buffered = await executor.collectStreamToResponse(
    new Response(data),
    model,
    "http://fixture",
    {},
    {}
  );
  for (const body of [
    await buffered.response.json(),
    parseSSEToGeminiResponse(data, model),
  ] as Completion[]) {
    assert.equal(body.choices[0].finish_reason, "content_filter");
    assert.ok(!body.choices[0].message.content);
  }
  const unspecified = { response: { promptFeedback: { blockReason: "BLOCK_REASON_UNSPECIFIED" } } };
  assert.equal(parseSSEToGeminiResponse(wire([unspecified]), model), null);
  assert.equal(geminiToClaudeResponse(unspecified, {}), null);
});
test("wrapped and native provider failures retain their upstream status, code and message on the direct stream", () => {
  for (const [status, code] of [
    [429, "RESOURCE_EXHAUSTED"],
    [503, "UNAVAILABLE"],
  ] as const) {
    const error = { code: status, status: code, message: "fixture provider failure" };
    for (const chunk of [{ error }, { response: { error } }]) {
      const state: { upstreamError?: { status: number; code: string; message: string } } = {};
      assert.equal(geminiToClaudeResponse(chunk, state), null);
      assert.equal(state.upstreamError?.status, status);
      assert.equal(state.upstreamError?.code, code);
      assert.equal(state.upstreamError?.message, error.message);
    }
  }
});

test("translated SSE forwards a native error event with its original status after public output", async () => {
  const { createSSEStream } = await import("../../open-sse/utils/stream.ts");
  for (const status of [429, 503]) {
    const code = status === 429 ? "RESOURCE_EXHAUSTED" : "UNAVAILABLE";
    const error = { code: status, status: code, message: "fixture provider failure" };
    for (const chunk of [{ response: { error } }, { error }]) {
      const failures: { status: number; code?: string }[] = [];
      const stream = createSSEStream({
        targetFormat: "antigravity",
        sourceFormat: "claude",
        provider: "antigravity",
        model,
        onFailure(e) {
          failures.push(e);
        },
      });
      const output = await new Response(
        new Response(wire([candidate({ text: "prefix" }), chunk])).body!.pipeThrough(stream)
      ).text();
      const data = output
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)));
      assert.equal(data.filter((event) => event.type === "error").length, 1);
      const nativeError = data.find((event) => event.type === "error").error;
      assert.equal(nativeError.type, status === 429 ? "rate_limit_error" : "api_error");
      assert.equal(nativeError.code, code);
      assert.ok(!data.some((event) => event.type === "message_stop"));
      assert.deepEqual(
        failures.map((f) => [f.status, f.code]),
        [[status, code]]
      );
    }
  }
});

test("buffered native failures take precedence over earlier text, tools and a trailing done marker", async () => {
  const { parseNonStreamingResponseBody } =
    await import("../../open-sse/handlers/chatCore/nonStreamingResponseParse.ts");
  const { runNonStreamingProviderLeg } =
    await import("../../open-sse/handlers/chatCore/nonStreamingProviderLeg.ts");
  const { baseInput } = await import("./_helpers/nonStreamingProviderLegFixtures.ts");
  for (const [status, code] of [
    [429, "RESOURCE_EXHAUSTED"],
    [503, "UNAVAILABLE"],
  ] as const) {
    const error = {
      code: status,
      status: code,
      message: "fixture buffered error",
      details: [{ private: "opaque-fixture-detail" }],
    };
    for (const chunk of [{ error }, { response: { error } }]) {
      const data =
        wire([candidate({ text: "unfinished" }, call("t1", "unfinished")), chunk, finish("STOP")]) +
        "data: [DONE]\n\n";
      const buffered = await executor.collectStreamToResponse(
        new Response(data),
        model,
        "http://fixture",
        {},
        {}
      );
      const body = await buffered.response.json();
      assert.equal(buffered.response.status, status);
      assert.equal(body.error.code, code);
      assert.ok(!body.choices);
      assert.doesNotMatch(JSON.stringify(body), /opaque-fixture-detail|unfinished/);
      const parsed = await parseNonStreamingResponseBody({
        providerResponse: new Response(data, { headers: { "content-type": "text/event-stream" } }),
        upstreamStream: true,
        providerHeaders: {},
        finalBody: {},
        targetFormat: "antigravity",
        model,
      });
      assert.equal(parsed.kind, "invalid_sse");
      assert.equal(parsed.status, status);
      assert.equal(parsed.code, code);
      assert.equal(parsed.message, "fixture buffered error");
      const outcome = await runNonStreamingProviderLeg(
        baseInput({
          provider: "antigravity",
          model,
          targetFormat: "antigravity",
          sourceFormat: "claude",
          executeProviderRequest: async () => ({
            response: new Response(data, { headers: { "content-type": "text/event-stream" } }),
            url: "http://fixture",
            headers: {},
            transformedBody: {},
          }),
        })
      );
      assert.equal(outcome.kind, "error");
      assert.equal(outcome.receipt.httpStatus, status);
      assert.equal(outcome.result.errorCode, code);
      assert.equal(outcome.receipt.termination, "provider_error");
    }
  }
});
