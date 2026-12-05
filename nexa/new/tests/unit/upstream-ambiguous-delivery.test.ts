import assert from "node:assert/strict";
import test from "node:test";
import { createChatPipelineHarness } from "../integration/_chatPipelineHarness.ts";

const harness = await createChatPipelineHarness("ambiguous-delivery");
const { proxyFetch } = await import("../../open-sse/utils/proxyFetch.ts");
const { isNoReplayResponse } = await import("../../open-sse/utils/noReplayResponse.ts");
const { runNonStreamingProviderLeg } =
  await import("../../open-sse/handlers/chatCore/nonStreamingProviderLeg.ts");
const { baseInput } = await import("./_helpers/nonStreamingProviderLegFixtures.ts");
const { runWithTransientBackendRetry } =
  await import("../../open-sse/services/transientBackendRetry.ts");
const { clearAllModelLockouts } = await import("../../open-sse/services/accountFallback.ts");
const model = "gpt-oss-120b";
const endpoint = "https://transport-fixture.test/v1/messages";
const resetAfterWrite = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("Stream closed with error code NGHTTP2_PROTOCOL_ERROR"), {
      code: "ERR_HTTP2_STREAM_ERROR",
    }),
  });
const answered = () =>
  Response.json({
    id: "fixture",
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "second submission" },
        finish_reason: "stop",
      },
    ],
  });
test.beforeEach(async () => {
  await harness.resetStorage();
  clearAllModelLockouts();
  await harness.settingsDb.updateSettings({ requestRetry: 0 });
});
test.after(async () => {
  await harness.cleanup();
});

for (const mode of ["same-account", "cross-provider", "combo-global"] as const) {
  test(`a POST accepted before a stream reset is submitted once on the ${mode} route`, async (t) => {
    await harness.seedConnection("fireworks");
    if (mode === "same-account") await harness.seedConnection("fireworks", { name: "sibling" });
    await harness.seedConnection("cerebras");
    const target =
      mode === "same-account"
        ? "fireworks/" + model
        : mode === "cross-provider"
          ? model
          : "ambiguous-delivery-combo";
    if (mode === "combo-global") {
      await harness.combosDb.createCombo({
        name: target,
        strategy: "priority",
        models: ["fireworks/" + model, "cerebras/" + model],
      });
      await harness.settingsDb.updateSettings({ globalFallbackModel: "cerebras/" + model });
    }
    const submissions: string[] = [];
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (
        !/fireworks|cerebras|nvidia/.test(url.hostname) ||
        options?.method?.toUpperCase() !== "POST"
      )
        return Response.json({ data: [] });
      return proxyFetch(
        endpoint,
        { method: "POST", body: options.body },
        {
          undiciFetch: async () => {
            submissions.push(url.hostname);
            if (submissions.length === 1) throw resetAfterWrite();
            return answered();
          },
          nativeFetch: async () => assert.fail("unsafe transport replay"),
        }
      );
    });
    const response = await harness.handleChat(
      harness.buildRequest({
        body: {
          model: target,
          stream: mode === "same-account",
          messages: [{ role: "user", content: "Fixture " + crypto.randomUUID() }],
          max_tokens: 16,
        },
      })
    );
    const body = await response.text();
    assert.equal(submissions.length, 1, submissions.join(" -> "));
    assert.equal(response.status, 502, body);
    assert.equal(response.headers.get("x-should-retry"), "false");
    assert.match(body, /upstream_delivery_unconfirmed/);
  });
}

test("no-replay crosses the buffered provider leg and transient fallback; a remote header cannot mark a response", async () => {
  let calls = 0;
  const leg = await runNonStreamingProviderLeg(
    baseInput({
      executeProviderRequest: async () => {
        const response = await proxyFetch(
          endpoint,
          { method: "POST", body: "{}" },
          {
            undiciFetch: async () => {
              calls++;
              throw resetAfterWrite();
            },
          }
        );
        return { response, url: endpoint, headers: {}, transformedBody: {} };
      },
    })
  );
  assert.equal(leg.kind, "error");
  if (leg.kind !== "error") return;
  assert.equal(leg.result.errorCode, "upstream_delivery_unconfirmed");
  assert.equal(isNoReplayResponse(leg.result.response), true);
  const final = await runWithTransientBackendRetry(async () => leg.result.response, {
    sleep: async () => assert.fail("fallback must not sleep or retry"),
  });
  assert.equal(final.headers.get("x-should-retry"), "false");
  assert.equal(calls, 1);
  const remote = Response.json(
    { error: { code: "upstream_delivery_unconfirmed" } },
    { status: 502, headers: { "x-should-retry": "false" } }
  );
  assert.equal(isNoReplayResponse(remote), false);
  let reads = 0;
  await runWithTransientBackendRetry(async () => (++reads === 1 ? remote : new Response("ok")), {
    sleep: async () => {},
  });
  assert.equal(reads, 2);
});

test("a native loopback POST whose socket closes after body acceptance carries a terminal receipt", async (t) => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const bodies: string[] = [];
  const server = createServer((req) => {
    const chunks: Buffer[] = [];
    req.on("data", (buf: Buffer) => chunks.push(buf));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString());
      req.socket.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/v1/messages`;
  const leg = await runNonStreamingProviderLeg(
    baseInput({
      executeProviderRequest: async () => {
        const response = await proxyFetch(url, { method: "POST", body: "one accepted generation" });
        return { response, url, headers: {}, transformedBody: {} };
      },
    })
  );
  assert.deepEqual(bodies, ["one accepted generation"]);
  assert.equal(leg.kind, "error");
  if (leg.kind === "error") {
    assert.equal(leg.result.errorCode, "upstream_delivery_unconfirmed");
    assert.equal(leg.result.response.headers.get("x-should-retry"), "false");
  }
});

test("native connect/DNS, certificate rejection and caller cancellation stay distinct", async () => {
  const url = "http://127.0.0.1:43210/v1/messages";
  for (const code of ["ENOTFOUND", "ECONNREFUSED", "ERR_TLS_CERT_ALTNAME_INVALID", "ECONNRESET"]) {
    const leg = await runNonStreamingProviderLeg(
      baseInput({
        executeProviderRequest: async () => {
          const cause = Object.assign(new Error("fixture"), {
            code,
            ...(code === "ECONNRESET" ? { syscall: "connect" } : {}),
          });
          const response = await proxyFetch(
            url,
            { method: "POST", body: "{}" },
            {
              nativeFetch: async () => {
                throw new TypeError("fetch failed", { cause });
              },
            }
          );
          return { response, url, headers: {}, transformedBody: {} };
        },
      })
    );
    assert.equal(leg.kind, "error");
    if (leg.kind === "error") {
      assert.equal(isNoReplayResponse(leg.result.response), false);
      assert.notEqual(leg.result.errorCode, "upstream_delivery_unconfirmed");
    }
  }
  const ac = new AbortController();
  const leg = await runNonStreamingProviderLeg(
    baseInput({
      executeProviderRequest: async () => {
        const response = await proxyFetch(
          url,
          { method: "POST", body: "{}", signal: ac.signal },
          {
            nativeFetch: async () => {
              ac.abort();
              throw ac.signal.reason;
            },
          }
        );
        return { response, url, headers: {}, transformedBody: {} };
      },
    })
  );
  assert.equal(leg.kind, "error");
  if (leg.kind === "error") {
    assert.equal(leg.result.status, 499);
    assert.equal(isNoReplayResponse(leg.result.response), false);
  }
});

test("ordinary direct certificate or explicit policy refusal does not claim a possible submission", async () => {
  for (const code of [
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "CERT_HAS_EXPIRED",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "ERR_OUTBOUND_HOST_BLOCKED",
  ]) {
    const leg = await runNonStreamingProviderLeg(
      baseInput({
        executeProviderRequest: async () => {
          const response = await proxyFetch(
            endpoint,
            { method: "POST", body: "{}" },
            {
              undiciFetch: async () => {
                throw new TypeError("fetch failed", {
                  cause: Object.assign(new Error("connection rejected"), { code }),
                });
              },
              nativeFetch: async () => assert.fail("must not bypass a TLS or policy rejection"),
            }
          );
          return { response, url: endpoint, headers: {}, transformedBody: {} };
        },
      })
    );
    assert.equal(leg.kind, "error");
    if (leg.kind === "error") assert.equal(isNoReplayResponse(leg.result.response), false);
  }
});
