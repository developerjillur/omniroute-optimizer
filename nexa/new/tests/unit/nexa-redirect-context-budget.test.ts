import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../../src/app/api/v1/messages/count_tokens/route.ts";
import { estimateFinalInputTokenBreakdown } from "../../open-sse/handlers/chatCore/contextEstimation.ts";
import { estimateTokens } from "../../open-sse/services/contextManager.ts";
import { translateRequest } from "../../open-sse/translator/index.ts";
import { __test_applyAntigravityGenerationDefaults as finish } from "../../open-sse/executors/antigravity.ts";

async function count(body: object) {
  const res = await POST(
    new Request("http://localhost/v1/messages/count_tokens", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );
  assert.equal(res.status, 200);
  const value = await res.json();
  assert.equal(value.source, "local");
  return value.input_tokens as number;
}
const tools = [
  {
    name: "lookup",
    description: "query a local collection ".repeat(130),
    input_schema: { type: "object", properties: { query: { type: "string" } } },
  },
];
test("local Claude count includes tool declarations even with a two-token message", async () => {
  const messages = [{ role: "user", content: "hello world" }];
  assert.equal(await count({ messages }), 2);
  assert.ok((await count({ messages, tools })) > 100);
});
test("image and document context is estimated on user turns and inside tool results without charging the base64 as text", async () => {
  for (const type of ["image", "document"]) {
    const media = {
      type,
      source: {
        type: "base64",
        media_type: type === "image" ? "image/png" : "application/pdf",
        data: "A".repeat(16000),
      },
    };
    const user = (content: unknown) => ({ messages: [{ role: "user", content }] });
    const top = await count(user([media]));
    assert.equal(top, estimateTokens(media));
    assert.ok(top > 0 && top < 4000);
    assert.equal(
      await count(user([{ type: "tool_result", tool_use_id: "r", content: [media] }])),
      top
    );
  }
});
test("responses input items outside compression's message view still contribute to the context gate", () => {
  const message = { role: "user", content: "short" };
  const call = {
    type: "function_call",
    call_id: "r",
    name: "lookup",
    arguments: JSON.stringify({ data: "long ".repeat(4000) }),
  };
  const input = [message, call, { type: "function_call_output", call_id: "r", output: "ok" }];
  assert.equal(estimateFinalInputTokenBreakdown({ input }).messages, estimateTokens(input));
});
test("native and wrapped Gemini count the same tools, contents and systemInstruction", () => {
  const gemini = {
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
    tools: [{ functionDeclarations: tools }],
    systemInstruction: { parts: [{ text: "rules ".repeat(250) }] },
  };
  for (const b of [gemini, { request: gemini }]) {
    const totals = estimateFinalInputTokenBreakdown(b);
    assert.equal(totals.system, estimateTokens(gemini.systemInstruction));
    assert.equal(totals.tools, estimateTokens(gemini.tools));
    assert.equal(totals.messages, estimateTokens(gemini.contents));
  }
});
test("a thinking request cannot raise an explicit output limit or send a fixed budget larger than the selected cap", () => {
  for (const target of ["gemini", "antigravity"]) {
    const translated = translateRequest(
      "claude",
      target,
      "gemini-2.5-pro",
      {
        model: "gemini-2.5-pro",
        messages: [{ role: "user", content: "Hi" }],
        max_tokens: 512,
        thinking: { type: "enabled", budget_tokens: 12000 },
      },
      true,
      { projectId: "fixture" },
      "agy"
    );
    const config = (translated.request ?? translated).generationConfig;
    assert.ok(config.maxOutputTokens <= 512, JSON.stringify(config));
    assert.ok(
      config.thinkingConfig?.thinkingBudget == null ||
        config.thinkingConfig.thinkingBudget < config.maxOutputTokens,
      JSON.stringify(config)
    );
  }
  const request = {
    generationConfig: {
      maxOutputTokens: 11000,
      thinkingConfig: { includeThoughts: true, thinkingBudget: 8000 },
    },
  };
  finish(request, "gemini-4-neon-high", 4096);
  assert.equal(request.generationConfig.maxOutputTokens, 4096);
  assert.ok(
    request.generationConfig.thinkingConfig.thinkingBudget == null ||
      request.generationConfig.thinkingConfig.thinkingBudget < 4096
  );
});

test("opaque reasoning is not charged as printable base64; adjacent public reasoning is counted", () => {
  const body = (n: number, text: string) => ({
    input: [
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text }],
        encrypted_content: "q".repeat(n),
      },
    ],
  });
  assert.equal(
    estimateFinalInputTokenBreakdown(body(20, "note")).total,
    estimateFinalInputTokenBreakdown(body(16000, "note")).total
  );
  assert.ok(
    estimateFinalInputTokenBreakdown(body(20, "note ".repeat(50))).total >
      estimateFinalInputTokenBreakdown(body(20, "note")).total
  );
});

test("each Claude request uses only its selected fresh connection and honors both input and output bounds at dispatch", async () => {
  const { getDbInstance } = await import("../../src/lib/db/core.ts");
  const { readConnectionTokenLimits } =
    await import("../../src/lib/db/models/connectionTokenLimits.ts");
  const { handleChatCore } = await import("../../open-sse/handlers/chatCore.ts");
  const { randomUUID } = await import("node:crypto");
  const db = getDbInstance();
  const provider = "openai-compatible-chat-context-qa",
    model = "account-only-model";
  const now = new Date().toISOString();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const insert = db.prepare(
    "INSERT INTO provider_connections(id,provider,auth_type,created_at,updated_at,synced_models_at) VALUES (?,?,'apikey',?,?,?)"
  );
  for (const [i, id] of ids.entries()) {
    insert.run(id, provider, now, now, i === 2 ? "2000-01-01T00:00:00Z" : now);
    db.prepare(
      "INSERT INTO key_value(namespace,key,value) VALUES ('syncedAvailableModels',?,?)"
    ).run(
      provider + ":" + id,
      JSON.stringify([
        {
          id: model,
          source: "imported",
          contextWindow: 8192,
          inputTokenLimit: i === 0 ? 400 : 8000,
          outputTokenLimit: i === 0 ? 96 : 320,
        },
      ])
    );
  }
  assert.equal(readConnectionTokenLimits(provider, model, ids[0])?.input, 400);
  assert.equal(readConnectionTokenLimits("another-provider", model, ids[0]), null);
  assert.equal(readConnectionTokenLimits(provider, model, ids[2]), null);
  assert.equal(readConnectionTokenLimits(provider, "different-model", ids[0]), null);
  const orig = globalThis.fetch;
  const outputs: number[] = [];
  const histories: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const wire = JSON.parse(String(init?.body));
    outputs.push(wire.max_tokens ?? wire.max_completion_tokens);
    histories.push(JSON.stringify(wire.messages));
    return Response.json({
      id: "fixture",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    });
  };
  const invoke = async (connectionId: string, text: string, requested = 1000) => {
    const body = {
      model,
      messages: [{ role: "user", content: text }],
      stream: false,
      max_tokens: requested,
    };
    return handleChatCore({
      body,
      modelInfo: { provider, model, extendedContext: false },
      credentials: {
        apiKey: "fixture",
        connectionId,
        providerSpecificData: { baseUrl: "http://127.0.0.1:9/v1" },
      },
      connectionId,
      clientRawRequest: { endpoint: "/v1/messages", body, headers: new Headers() },
      comboName: undefined,
      onCredentialsRefreshed: undefined,
      onRequestSuccess: undefined,
      onStreamFailure: undefined,
      onDisconnect: undefined,
      log: { debug() {}, info() {}, warn() {}, error() {} },
      userAgent: "unit-test",
      isCombo: false,
    });
  };
  try {
    const denied = await invoke(ids[0], "q".repeat(8000));
    assert.equal(denied.success, false);
    assert.match(String(denied.error), /prompt is too long.*400 maximum/);
    assert.equal(outputs.length, 0);
    assert.equal((await invoke(ids[0], "short")).success, true);
    assert.equal((await invoke(ids[1], "q".repeat(8000))).success, true);
    assert.ok(histories[1].includes("q".repeat(8000)));
    assert.equal((await invoke(ids[1], "short", 42)).success, true);
    assert.deepEqual(outputs, [96, 320, 42]);
    db.prepare("UPDATE provider_connections SET is_active=0 WHERE id=?").run(ids[0]);
    assert.equal(readConnectionTokenLimits(provider, model, ids[0]), null);
  } finally {
    globalThis.fetch = orig;
  }
});
