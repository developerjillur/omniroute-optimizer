import assert from "node:assert/strict";
import test from "node:test";
import {
  sendAntigravityRequest,
  tryCreditsRetry,
} from "../../open-sse/executors/antigravity/executeAttempt.ts";
import { shouldSkipCredentialRefresh } from "../../open-sse/handlers/chatCore/skipCredentialRefresh.ts";

const message =
  "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";
const denied = () =>
  Response.json(
    { error: { code: 403, status: "PERMISSION_DENIED", message } },
    { status: 403 },
  );

for (const provider of ["agy", "antigravity"]) {
  test(
    provider +
      " surfaces the first ToS denial without replaying its project header",
    async (t) => {
      const headerAtSend: Array<string | null> = [];
      const send = t.mock.method(
        globalThis,
        "fetch",
        async (_input: unknown, init?: RequestInit) => {
          headerAtSend.push(
            new Headers(init?.headers).get("x-goog-user-project"),
          );
          return denied();
        },
      );
      const { response } = await sendAntigravityRequest(
        provider,
        "https://example.invalid/v1internal:streamGenerateContent",
        "gemini-2.5-flash",
        {
          "Content-Type": "application/json",
          "x-goog-user-project": "fixture-project",
        },
        {
          project: "fixture-project",
          model: "gemini-2.5-flash",
          request: { contents: [] },
        },
        { accessToken: "offline", projectId: "fixture-project" },
        true,
        null,
        { debug() {}, info() {}, warn() {}, error() {} },
        0,
        { value: 0 },
        "offline-policy-check",
      );
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error.message, message);
      assert.equal(send.mock.callCount(), 1);
      assert.deepEqual(headerAtSend, ["fixture-project"]);
    },
  );

  test(
    provider + " keeps the same-token refresh from resending a terms denial",
    async () => {
      const response = denied();
      assert.equal(await shouldSkipCredentialRefresh(provider, response), true);
      assert.equal((await response.json()).error.message, message);
    },
  );
}

for (const stream of [false, true]) {
  test(
    "Google One credit request forwards the original policy denial, stream=" +
      stream,
    async (t) => {
      const upstream = denied();
      const send = t.mock.method(globalThis, "fetch", async () => upstream);
      const result = await tryCreditsRetry(
        "antigravity",
        "https://example.invalid/v1internal:streamGenerateContent",
        { "Content-Type": "application/json" },
        { model: "gemini-2.5-flash", request: { contents: [] } },
        { accessToken: "offline" },
        stream,
        null,
        { debug() {}, info() {}, warn() {}, error() {} },
        "offline-credit-test",
        () => assert.fail("a rejected call cannot contribute credits"),
        { value: 0 },
        null,
      );
      assert.equal(result?.response, upstream);
      assert.equal(result.response.status, 403);
      assert.equal((await result.response.json()).error.message, message);
      assert.equal(send.mock.callCount(), 1);
    },
  );
}
