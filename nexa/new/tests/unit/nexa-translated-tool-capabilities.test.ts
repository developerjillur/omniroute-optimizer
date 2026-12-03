import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixture = mkdtempSync(join(tmpdir(), "translated-tool-capabilities-"));
process.env.DATA_DIR = fixture;
const { translateRequest } = await import("../../open-sse/translator/index.ts");
const { resetDbInstance } = await import("../../src/lib/db/core.ts");
test.after(() => {
  resetDbInstance();
  rmSync(fixture, { recursive: true, force: true });
});

const routes = {
  chat: ["openai", "openai", "gpt-5"],
  gemini: ["gemini", "gemini", "gemini-4-neon-high"],
  agy: ["antigravity", "agy", "gemini-4-neon-high"],
  codex: ["openai-responses", "codex", "gpt-6.1"],
  claude: ["claude", "claude", "claude-fable-5"],
};
const read = {
  name: "Read",
  input_schema: { type: "object", properties: { path: { type: "string" } } },
};
const hosted = { type: "web_fetch_20250910", name: "web_fetch", max_uses: 1 };
const advisor = { type: "advisor_20260301", name: "advisor" };
const placeholder = {
  name: "DeferredToolPlaceholder",
  defer_loading: true,
  description:
    "Reserved placeholder that keeps deferred tool loading active; never call this tool.",
  input_schema: { type: "object", properties: {} },
};
function bridge(route: keyof typeof routes, tools: object[], tool_choice: object, stream = true) {
  const [target, provider, model] = routes[route];
  const body = {
    model,
    max_tokens: 2048,
    messages: [{ role: "user", content: "fixture" }],
    tools,
    tool_choice,
  };
  const out = translateRequest("claude", target, model, body, stream, {}, provider);
  return out.request ?? out;
}
function rejects(run: () => unknown, pattern: RegExp) {
  assert.throws(
    run,
    (err: Error & { statusCode?: number; errorType?: string }) =>
      err.statusCode === 400 && err.errorType === "unsupported_feature" && pattern.test(err.message)
  );
}
test("Gemini explicit single-call requests with executable tools fail before dispatch on both transports", () => {
  for (const route of ["gemini", "agy"] as const)
    for (const stream of [true, false])
      for (const choice of [{ type: "auto" }, { type: "any" }, { type: "tool", name: "Read" }]) {
        rejects(
          () => bridge(route, [read], { ...choice, disable_parallel_tool_use: true }, stream),
          /disable_parallel_tool_use/
        );
      }
});
test("native Claude and Responses retain their single-call control; Gemini accepts unrestricted or noncallable turns", () => {
  const serial = { type: "any", disable_parallel_tool_use: true };
  assert.deepEqual(bridge("claude", [read], serial).tool_choice, serial);
  assert.equal(bridge("codex", [read], serial).parallel_tool_calls, false);
  for (const route of ["gemini", "agy"] as const) {
    assert.equal(
      bridge(route, [read], { type: "none", disable_parallel_tool_use: true }).toolConfig
        ?.functionCallingConfig.mode,
      "NONE"
    );
    assert.ok(bridge(route, [read], { type: "any", disable_parallel_tool_use: false }).tools);
    assert.doesNotThrow(() => bridge(route, [], { type: "auto", disable_parallel_tool_use: true }));
  }
});
test("translated routes do not fabricate execution of a native-only tool or invent its predefined client schema", () => {
  for (const route of ["gemini", "agy", "codex"] as const)
    for (const [type, name] of [
      ["web_fetch_20250910", "web_fetch"],
      ["code_execution_20250825", "code_execution"],
      ["tool_search_tool_regex_20251119", "tool_search_tool_regex"],
      ["tool_search_tool_bm25_20251119", "tool_search_tool_bm25"],
      ["bash_20250124", "bash"],
      ["text_editor_20250728", "str_replace_based_edit_tool"],
      ["memory_20250818", "memory"],
      ["computer_20251124", "computer"],
    ]) {
      for (const choice of [{ type: "any" }, { type: "tool", name }, { type: "auto" }])
        rejects(() => bridge(route, [{ type, name }, read], choice), new RegExp(type));
    }
});
test("a disabled or excluded unsupported tool cannot block callable client definitions; genuine custom and native passthrough survive", () => {
  for (const route of ["gemini", "agy", "codex"] as const) {
    const none = bridge(route, [hosted, read], { type: "none" });
    assert.doesNotMatch(JSON.stringify(none.tools), /web_fetch/);
    const selected = bridge(route, [hosted, read], { type: "tool", name: "Read" });
    assert.match(JSON.stringify(selected.tools), /Read/);
    assert.doesNotMatch(JSON.stringify(selected.tools), /web_fetch/);
    const custom = { ...read, name: "web_fetch" };
    assert.match(
      JSON.stringify(bridge(route, [custom], { type: "tool", name: "web_fetch" }).tools),
      /web_fetch/
    );
  }
  const [native] = bridge("claude", [hosted], { type: "tool", name: hosted.name }).tools;
  for (const [field, value] of Object.entries(hosted)) assert.equal(native[field], value);
});
test("direct and routed Gemini omit native advisor and deferred sentinel while keeping genuinely executable tools", () => {
  for (const route of ["gemini", "agy"] as const) {
    const defs = bridge(route, [advisor, placeholder, read], { type: "auto" }).tools;
    assert.match(JSON.stringify(defs), /Read/);
    assert.doesNotMatch(JSON.stringify(defs), /advisor|DeferredToolPlaceholder/);
    for (const tool of [advisor, placeholder])
      rejects(
        () => bridge(route, [tool, read], { type: "tool", name: tool.name }),
        new RegExp(tool.name)
      );
  }
});

test("Gemini cannot silently replace forced search or broaden a restricted grounding request", () => {
  const search = { type: "web_search_20250305", name: "web_search" };
  for (const route of ["gemini", "agy"] as const) {
    for (const tools of [[search], [read, search]])
      rejects(
        () => bridge(route, tools, { type: "tool", name: "web_search" }),
        /required hosted web_search/
      );
    rejects(() => bridge(route, [search], { type: "any" }), /required hosted web_search/);
    for (const [field, value] of Object.entries({
      allowed_domains: ["example.invalid"],
      blocked_domains: ["example.invalid"],
      user_location: { city: "Dhaka" },
    })) {
      rejects(
        () => bridge(route, [{ ...search, [field]: value }], { type: "auto" }),
        new RegExp(field)
      );
    }
    const automatic = bridge(route, [search], { type: "auto" });
    assert.ok(automatic.tools.some((tool: Record<string, unknown>) => tool.googleSearch != null));
  }
});

test("active hosted search limits cannot disappear on Gemini or Responses, while mixed stock declarations keep the client tools", () => {
  const search = { type: "web_search_20250305", name: "web_search", max_uses: 8 };
  for (const route of ["gemini", "agy", "codex"] as const) {
    rejects(() => bridge(route, [search], { type: "auto" }), /max_uses/);
    const active = bridge(route, [search, read], { type: "auto" });
    assert.match(JSON.stringify(active.tools), /Read/);
    assert.doesNotMatch(JSON.stringify(active.tools), /googleSearch|web_search/);
  }
  rejects(() => bridge("chat", [search], { type: "auto" }), /hosted web_search/);
  const optional = bridge("chat", [search, read], { type: "auto" });
  assert.match(JSON.stringify(optional.tools), /Read/);
  assert.doesNotMatch(JSON.stringify(optional.tools), /web_search/);
  const genuine = { ...read, name: "web_search" };
  assert.match(JSON.stringify(bridge("chat", [genuine], { type: "auto" }).tools), /web_search/);
  const target = bridge(
    "codex",
    [{ type: search.type, name: search.name, allowed_domains: ["example.invalid"] }],
    { type: "auto" }
  );
  assert.deepEqual(target.tools[0].filters.allowed_domains, ["example.invalid"]);
});

test("the provider executors keep Codex serialization and the ordinary Antigravity Read declaration on their wire bodies", async () => {
  const { CodexExecutor } = await import("../../open-sse/executors/codex.ts");
  const { AntigravityExecutor } = await import("../../open-sse/executors/antigravity.ts");
  const params = bridge("codex", [read], { type: "any", disable_parallel_tool_use: true });
  const wire = new CodexExecutor().transformRequest("gpt-6.1", params, true, {});
  assert.equal(wire.parallel_tool_calls, false);
  const credentials = { projectId: "fixture", connectionId: "fixture" };
  const model = "gemini-4-neon-high";
  const body = {
    model,
    messages: [{ role: "user", content: "fixture" }],
    tool_choice: { type: "auto" },
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 8 }, read],
  };
  const translated = translateRequest(
    "claude",
    "antigravity",
    model,
    body,
    true,
    credentials,
    "agy"
  );
  const result = await new AntigravityExecutor().transformRequest(
    model,
    translated,
    true,
    credentials
  );
  assert.ok(!(result instanceof Response));
  assert.match(JSON.stringify(result.request.tools), /Read/);
  assert.doesNotMatch(JSON.stringify(result.request.tools), /googleSearch|web_search/);
});

test("a completed native advisor's public text survives a model switch without exposing opaque result data", () => {
  for (const route of ["gemini", "agy", "codex"] as const) {
    const [target, provider, model] = routes[route];
    const body = {
      model,
      messages: [
        { role: "user", content: "fixture" },
        {
          role: "assistant",
          content: [
            { type: "server_tool_use", id: "advisor1", name: "advisor", input: {} },
            {
              type: "advisor_tool_result",
              tool_use_id: "advisor1",
              content: { type: "advisor_result", text: "visible-advice" },
            },
            {
              type: "advisor_tool_result",
              tool_use_id: "advisor2",
              content: { type: "encrypted_result", data: "opaque-advice" },
            },
            { type: "text", text: "continue" },
          ],
        },
        { role: "user", content: "next" },
      ],
      tools: [read],
    };
    const result = translateRequest("claude", target, model, body, true, {}, provider);
    const serialized = JSON.stringify(result.request?.contents ?? result.contents ?? result.input);
    assert.match(serialized, /visible-advice/);
    assert.doesNotMatch(serialized, /opaque-advice|advisor1|advisor2/);
  }
});
