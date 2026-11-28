import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "google-terms-chat-"));
process.env.DATA_DIR = dataDir;
process.env.REQUIRE_API_KEY = "false";
process.env.MITM_AUTO_RECOVER = "false";
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
process.env.API_KEY_SECRET = "only-for-this-offline-test";

const message =
  "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";
const physical: string[] = [];
const otherRequests: string[] = [];
const serveFixture = async (url: unknown, init?: RequestInit) => {
  const address = new URL(String(url));
  if (
    address.pathname.endsWith(":streamGenerateContent") ||
    address.pathname.endsWith(":generateContent")
  ) {
    physical.push(new Headers(init?.headers).get("authorization") ?? "");
    return Response.json(
      { error: { code: 403, message, status: "PERMISSION_DENIED" } },
      { status: 403 },
    );
  }
  otherRequests.push(address.pathname);
  throw new Error(
    "Unexpected network request during the offline test: " + address.pathname,
  );
};
mock.method(globalThis, "fetch", serveFixture);

const { createProviderConnection } =
  await import("../../src/lib/db/providers.ts");
const { initTranslators } = await import("../../open-sse/translator/index.ts");
const { handleChat } = await import("../../src/sse/handlers/chat.ts");
const { handleComboChat } = await import("../../open-sse/services/combo.ts");

const { seedAntigravityIdeVersionCache, seedAntigravityCliVersionCache } =
  await import("../../open-sse/services/antigravityVersion.ts");

test.after(() => {
  mock.restoreAll();
});

test("a real chat denial stops sibling Gmail selection and the enclosing combo", async () => {
  mock.method(globalThis, "fetch", serveFixture);
  seedAntigravityIdeVersionCache("1.0.0");
  seedAntigravityCliVersionCache("1.0.0");
  initTranslators();
  for (const [index, name] of ["first", "second"].entries()) {
    await createProviderConnection({
      provider: "antigravity",
      authType: "oauth",
      email: name + "@example.test",
      name,
      accessToken: "offline-" + name,
      refreshToken: "offline-refresh-" + name,
      priority: index + 1,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      testStatus: "active",
      isActive: true,
      providerSpecificData: { projectId: "fixture-project" },
    });
  }
  const targets: string[] = [];
  const models = [
    "antigravity/gemini-3.8-flash-high",
    "agy/gemini-3.8-flash-medium",
  ];
  const result = await handleComboChat({
    body: { messages: [{ role: "user", content: "test" }] },
    combo: {
      name: "google-terms-offline",
      strategy: "priority",
      models,
      config: {
        maxRetries: 2,
        maxSetRetries: 2,
        retryDelayMs: 0,
        setRetryDelayMs: 0,
      },
    },
    log: { info() {}, warn() {}, debug() {}, error() {} },
    allCombos: [],
    settings: {},
    handleSingleModel: async (_body, model) => {
      targets.push(model);
      if (model !== models[0])
        return Response.json(
          { error: { message: "unexpected fallback" } },
          { status: 409 },
        );
      return handleChat(
        new Request("http://localhost/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [{ role: "user", content: "offline check" }],
          }),
        }),
      );
    },
  });
  assert.equal(result.status, 403, await result.clone().text());
  assert.match(await result.text(), /terms of service/i);
  assert.equal(physical.length, 1, "only one model inference was sent");
  assert.deepEqual(targets, [models[0]]);
  assert.deepEqual(otherRequests, [], "no refresh or external follow-up");
});
