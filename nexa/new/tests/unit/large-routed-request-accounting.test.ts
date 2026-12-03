import assert from "node:assert/strict";
import { test } from "node:test";
import { isInputTokenCountPlausible } from "../../open-sse/utils/usageTracking.ts";
import { captureCurrentProviderBody, runWithCapture, type ProviderRequestPrepared } from "../../open-sse/utils/providerRequestLogging.ts";

test("accounting never stringifies all the inline image data for a normal usage report", () => {
  const body = { messages: [{ content: [{ type: "image", source: { data: "A".repeat(1 << 20) } }] }] };
  const stringify = JSON.stringify;
  let fullSerializations = 0;
  JSON.stringify = new Proxy(stringify, {
    apply(target, receiver, args) {
      const encoded = Reflect.apply(target, receiver, args);
      if (encoded && encoded.length >= 1 << 20) fullSerializations++;
      return encoded;
    },
  });
  try {
    assert.equal(isInputTokenCountPlausible(29000, body), true);
    assert.equal(fullSerializations, 0);
  } finally {
    JSON.stringify = stringify;
  }
});

test("wire capture parses once across explicit capture and fetch, and never when inactive", async () => {
  const fetchBefore = globalThis.fetch;
  const parse = JSON.parse;
  const wire = '{"model":"fixture","messages":[]}';
  const url = "http://fixture.invalid/";
  let parses = 0;
  let writes = 0;
  let latest: ProviderRequestPrepared | null = null;
  JSON.parse = function (text, reviver) {
    if (text === wire) parses++;
    return parse(text, reviver);
  };
  globalThis.fetch = async () => new Response(null);
  try {
    await captureCurrentProviderBody(url, {}, wire);
    await runWithCapture({
      latest: () => latest,
      capture(request) { writes++; latest = request; },
      body: (fallback) => fallback,
    }, async () => {
      await captureCurrentProviderBody(url, {}, wire);
      await fetch(url, { method: "POST", body: wire });
    });
    assert.equal(writes, 1);
    assert.equal(parses, 1);
  } finally {
    JSON.parse = parse;
    globalThis.fetch = fetchBefore;
  }
});

test("near the usage boundary the exact UTF-8 JSON size still wins", () => {
  for (const data of [
    "a".repeat(8191) + "😀" + "\ud800".repeat(8194),
    '"\\\n\t'.repeat(5000),
    "বাংলা".repeat(2000),
  ]) {
    const body = {messages: [{text: data}], omitted: undefined};
    const limit = 8192 + 2 * Buffer.byteLength(JSON.stringify(body));
    assert.equal(isInputTokenCountPlausible(limit, body), true);
    assert.equal(isInputTokenCountPlausible(limit + 1, body), false);
  }
});

test("missing usage never tokenizes the encoded bytes of image tool results", async () => {
  const { estimateInputTokens } = await import("../../open-sse/utils/usageEstimation.ts");
  const estimate = (data: string) => estimateInputTokens({messages: [{role: "user", content: [
    {type: "tool_result", tool_use_id: "read", content: [
      {type: "image", source: {type: "base64", media_type: "image/png", data}},
      {type: "text", text: "receipt"},
    ]},
  ]}]});
  const small = estimate("YQ==");
  assert.equal(estimate("aB2/".repeat(32_768)), small);
  assert.ok(small >= 1200);
});

test("stream telemetry counts the exact encoded bytes for repeated large media and escaped text", async () => {
  const { serializedJsonBytes } = await import("../../open-sse/utils/jsonSize.ts");
  const body = {image: "aBc3+/".repeat(14000), note: "কথা😀\n\\\"".repeat(2500)};
  assert.equal(serializedJsonBytes(body), Buffer.byteLength(JSON.stringify(body)));
  assert.equal(serializedJsonBytes({toJSON: () => undefined}), null);
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.equal(serializedJsonBytes(cycle), null);
});
