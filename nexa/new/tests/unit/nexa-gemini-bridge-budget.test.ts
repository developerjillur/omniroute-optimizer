import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureDir = mkdtempSync(join(tmpdir(), "gemini-bridge-cap-"));
process.env.DATA_DIR = fixtureDir;
const { getDbInstance, resetDbInstance } =
  await import("../../src/lib/db/core.ts");
const { AntigravityExecutor } =
  await import("../../open-sse/executors/antigravity.ts");
const { translateRequest } = await import("../../open-sse/translator/index.ts");
const { createSSEStream } = await import("../../open-sse/utils/stream.ts");
const { createStreamContentWatcher } =
  await import("../../open-sse/utils/streamReadiness.ts");
const { translateNonStreamingResponse } =
  await import("../../open-sse/handlers/responseTranslator.ts");

// v3.8.55 catalogues gemini-4-neon (65535 declared output tokens), so a neon id no longer is
// the inventory-only dynamic tier this fixture needs: use a tier id the catalogue does not know.
const model = "gemini-4-ion-xhigh";
test.after(() => {
  resetDbInstance();
  rmSync(fixtureDir, { recursive: true, force: true });
});

function seed(id: string, limit: number, ageDays = 0) {
  const db = getDbInstance();
  const now = new Date(Date.now() - ageDays * 86400000).toISOString();
  db.prepare(
    "INSERT INTO provider_connections(id, provider, auth_type, created_at, updated_at, synced_models_at) VALUES (?, 'agy', 'oauth', ?, ?, ?)",
  ).run(id, now, now, now);
  const rows = [model, "gemini-4-carbon-high"].map((id) => ({
    id,
    name: id,
    source: "imported",
    outputTokenLimit: limit,
  }));
  db.prepare(
    "INSERT INTO key_value(namespace, key, value) VALUES ('syncedAvailableModels', ?, ?)",
  ).run("agy:" + id, JSON.stringify(rows));
}

async function outgoing(
  connectionId: string,
  requested: number | undefined,
  stream: boolean,
  target = model,
) {
  const credentials = { connectionId, projectId: "fixture-project" };
  const message = {
    model: target,
    messages: [{ role: "user", content: "OK" }],
    stream,
    max_tokens: requested,
  };
  const translated = translateRequest(
    "claude",
    "antigravity",
    target,
    message,
    stream,
    credentials,
    "agy",
  );
  const body = await new AntigravityExecutor().transformRequest(
    target,
    translated,
    stream,
    credentials,
  );
  if (body instanceof Response) throw new Error("unexpected response");
  return (body.request as { generationConfig: { maxOutputTokens?: number } })
    .generationConfig.maxOutputTokens;
}

test("native Claude budget follows exact fresh account model inventory", async () => {
  seed("fixture-a", 262144);
  seed("fixture-b", 24000);
  seed("fixture-stale", 262144, 365);
  for (const stream of [true, false]) {
    assert.equal(await outgoing("fixture-a", 128000, stream), 128000);
    assert.equal(await outgoing("fixture-a", 16384, stream), 16384);
    assert.equal(
      await outgoing("fixture-a", 128000, stream, "gemini-4-carbon-high"),
      32768,
    );
    assert.equal(await outgoing("fixture-b", 128000, stream), 24000);
    assert.equal(
      await outgoing("fixture-a", 3072, stream, "gemini-4-carbon-high"),
      3072,
    );
    assert.equal(await outgoing("fixture-a", undefined, stream), undefined);
    assert.equal(await outgoing("fixture-stale", 128000, stream), 16384);
    assert.equal(await outgoing("missing", 128000, stream), 16384);
  }
});

function geminiFrame(candidate: object) {
  return (
    "data: " +
    JSON.stringify({ response: { candidates: [candidate] } }) +
    "\n\n"
  );
}
async function replay(candidate: object) {
  type Completion = {
    responseBody: {
      choices: {
        finish_reason: string;
        message: { tool_calls: { id: string; function: { name: string; arguments: string } }[] };
      }[];
    };
  };
  const completions: Completion[] = [];
  const pipe = createSSEStream({
    mode: "translate",
    sourceFormat: "claude",
    targetFormat: "antigravity",
    model,
    provider: "agy",
    pendingRequestId: false,
    onComplete: (data) => {
      completions.push({ responseBody: data.responseBody as Completion["responseBody"] });
    },
  });
  const response = new Response(
    new Response(geminiFrame(candidate)).body!.pipeThrough(pipe),
  );
  const wire = await response.text();
  assert.equal(completions.length, 1);
  return { wire, completion: completions[0] };
}

test("empty MAX_TOKENS is a length terminal on the Claude stream and ledger", async () => {
  const candidate = { finishReason: "MAX_TOKENS" };
  const watcher = createStreamContentWatcher({ contentProbe: true });
  watcher.note(geminiFrame(candidate));
  watcher.finish();
  assert.equal(watcher.sawLegitEmptyTerminal(), true);
  const { wire, completion } = await replay(candidate);
  assert.match(wire, /"stop_reason":"max_tokens"/);
  assert.match(wire, /message_stop/);
  assert.doesNotMatch(wire, /empty response|event: error|content_block_start/);
  assert.equal(completion.responseBody.choices[0].finish_reason, "length");
});

test("tool-only turn preserves tool identity, args and ledger finish", async () => {
  const { wire, completion } = await replay({
    content: {
      parts: [
        {
          functionCall: {
            name: "Read",
            id: "toolu_demo",
            args: { file: "fixture" },
          },
        },
      ],
    },
    finishReason: "STOP",
  });
  assert.match(wire, /"stop_reason":"tool_use"/);
  const choice = completion.responseBody.choices[0];
  assert.equal(choice.finish_reason, "tool_calls");
  assert.equal(choice.message.tool_calls[0].id, "toolu_demo");
  assert.deepEqual(choice.message.tool_calls[0].function, {
    name: "Read",
    arguments: '{"file":"fixture"}',
  });
});

test("a genuinely empty successful stop still fails", async () => {
  await assert.rejects(replay({ finishReason: "STOP" }), /empty response/i);
});
test("buffered length-only completion has no invented assistant text", () => {
  for (const content of [null, "", "   "]) {
    const result = translateNonStreamingResponse(
      {
        choices: [
          { message: { role: "assistant", content }, finish_reason: "length" },
        ],
      },
      "openai",
      "claude",
    );
    assert.equal(result.stop_reason, "max_tokens");
    assert.deepEqual(result.content, []);
  }
});

test("partial lifecycle after a native max_tokens delta remains an error", async () => {
  const events = [
    {
      type: "message_start",
      message: { id: "fixture", role: "assistant", content: [] },
    },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } },
  ];
  const wire = events
    .map((event) => "data: " + JSON.stringify(event) + "\n\n")
    .join("");
  const pipe = createSSEStream({
    mode: "passthrough",
    clientResponseFormat: "claude",
    pendingRequestId: false,
  });
  await assert.rejects(
    new Response(new Response(wire).body!.pipeThrough(pipe)).text(),
    /empty response/i,
  );
});
