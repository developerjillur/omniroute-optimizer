import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "google-terms-probe-"));
process.env.DATA_DIR = dir;
process.env.MITM_AUTO_RECOVER = "false";
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
const providers = await import("../../src/lib/db/providers.ts");
const { testSingleConnection } = await import("../../src/app/api/providers/[id]/test/route.ts");
const { getAntigravityUsage } = await import("../../open-sse/services/usage/antigravity.ts");
const { GOOGLE_TERMS_MESSAGE } = await import("../../open-sse/services/googleTermsDenial.ts");

test("a denied provider test disables matching Gmail routes before another probe or quota request", async (t) => {
  const createId = async (provider: string) => {
    const row = await providers.createProviderConnection({
      provider,
      authType: "oauth",
      email: "probe@example.test",
      accessToken: "fixture-only",
      providerSpecificData: { projectId: "fixture-test-1234" },
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      isActive: true,
    });
    assert.ok(typeof row.id === "string" && row.id.length > 0);
    return row.id;
  };
  const primaryId = await createId("agy");
  const siblingId = await createId("antigravity");
  const send = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: { code: 403, message: GOOGLE_TERMS_MESSAGE, status: "PERMISSION_DENIED" } },
      { status: 403 }
    )
  );
  const first = await testSingleConnection(primaryId);
  assert.equal(first.valid, false);
  assert.equal(first.diagnosis?.type, "account_deactivated");
  assert.ok(send.mock.callCount() > 0);
  const attempts = send.mock.callCount();
  for (const id of [primaryId, siblingId]) {
    assert.equal(providers.isGoogleTermsAccountDisabled(id), true);
    const row = await providers.getProviderConnectionById(id);
    assert.equal(row.isActive, false);
    assert.equal(row.testStatus, "banned");
    await providers.updateProviderConnection(id, {
      testStatus: "active",
      isActive: true,
      lastError: null,
    });
    assert.equal((await providers.getProviderConnectionById(id)).isActive, false);
    const probe = await testSingleConnection(id);
    assert.equal(probe.valid, false);
    assert.equal(probe.statusCode, 403);
  }
  const quota = await getAntigravityUsage(
    "antigravity",
    "fixture-only",
    {},
    "fixture-test-1234",
    siblingId
  );
  assert.equal(quota.message, GOOGLE_TERMS_MESSAGE);
  assert.equal(send.mock.callCount(), attempts);
});
