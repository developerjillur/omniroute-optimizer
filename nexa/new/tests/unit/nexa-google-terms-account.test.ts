import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { disableGoogleTermsRows } from "../../src/lib/db/providers/googleTermsStop.ts";
import {
  hasGoogleTermsBlock,
  prepareTokenRefreshUpdate,
} from "../../src/lib/providers/googleAccountHealth.ts";
import {
  GOOGLE_TERMS_MESSAGE,
  isGoogleTermsDenial,
} from "../../open-sse/services/googleTermsDenial.ts";
import { googleTermsTransport } from "../../open-sse/services/googleTermsTransport.ts";
import { registerConnectionStore } from "../../open-sse/utils/registeredConnectionStore.ts";

const localized = {
  error: {
    code: 403,
    message: "Service suspendu",
    details: [{ reason: "TOS_VIOLATION", domain: "cloudcode-pa.googleapis.com" }],
  },
};
test("only a Google account-level terms denial on 403 is terminal", () => {
  for (const provider of ["agy", "antigravity"]) {
    for (const value of [
      GOOGLE_TERMS_MESSAGE,
      localized,
      { upstream_details: localized },
      JSON.stringify(localized),
      "[403]: Antigravity upstream error (403): " + GOOGLE_TERMS_MESSAGE,
    ]) {
      assert.equal(isGoogleTermsDenial(provider, 403, value), true);
    }
    for (const value of [
      { error: { message: "Verify your account to continue" } },
      "PERMISSION_DENIED",
      {
        error: {
          message: "Terms of Service",
          details: [{ reason: "TOS_VIOLATION", domain: "example.invalid" }],
        },
      },
      { input: localized },
      "Your request violates our Terms of Service",
    ]) {
      assert.equal(isGoogleTermsDenial(provider, 403, value), false);
    }
    assert.equal(isGoogleTermsDenial(provider, 429, localized), false);
  }
  assert.equal(isGoogleTermsDenial("gemini", 403, localized), false);
});

test("atomic stop covers both profiles of the same Google identity without changing credentials or others", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE provider_connections (id TEXT PRIMARY KEY, provider TEXT, email TEXT,
      is_active INTEGER DEFAULT 1, test_status TEXT DEFAULT 'active', error_code INTEGER,
      last_error_type TEXT, last_error_source TEXT, last_error TEXT, last_error_at TEXT,
      updated_at TEXT, rate_limited_until TEXT, provider_specific_data TEXT, access_token TEXT)`);
    const add = db.prepare(
      "INSERT INTO provider_connections(id,provider,email,provider_specific_data,access_token) VALUES(?,?,?,?,?)"
    );
    for (const [id, provider, email] of [
      ["a", "agy", " User@example.test "],
      ["b", "antigravity", "USER@example.test"],
      ["c", "agy", "other@example.test"],
      ["d", "claude", "user@example.test"],
      ["e", "agy", ""],
      ["f", "antigravity", ""],
    ]) {
      add.run(id, provider, email, '{"custom":7}', "fixture-only");
    }
    assert.deepEqual(disableGoogleTermsRows(db, "d", "t").sort(), []);
    assert.deepEqual(disableGoogleTermsRows(db, "a", "t").sort(), ["a", "b"]);
    const inspect = db.prepare("SELECT * FROM provider_connections WHERE id = ?");
    for (const id of ["a", "b"]) {
      const r = inspect.get(id)!;
      assert.equal(r.is_active, 0);
      assert.equal(r.test_status, "banned");
      assert.equal(r.access_token, "fixture-only");
      assert.deepEqual(JSON.parse(String(r.provider_specific_data)), {
        custom: 7,
        googleTermsDeniedAt: "t",
        banDisabledAt: "t",
      });
    }
    for (const id of ["c", "d", "e", "f"]) assert.equal(inspect.get(id)!.is_active, 1);
    assert.deepEqual(disableGoogleTermsRows(db, "e", "t"), ["e"]);
    assert.equal(inspect.get("f")!.is_active, 1);
  } finally {
    db.close();
  }
});

test("a successful refresh or old probe cannot reactivate a suspended identity", () => {
  const old = {
    provider: "agy",
    isActive: false,
    testStatus: "banned",
    errorCode: 403,
    lastErrorType: "account_deactivated",
    providerSpecificData: { googleTermsDeniedAt: "t", banDisabledAt: "t" },
  };
  assert.equal(hasGoogleTermsBlock(old), true);
  const patch = prepareTokenRefreshUpdate(old, {
    testStatus: "active",
    isActive: true,
    lastError: null,
    errorCode: null,
    providerSpecificData: { googleTermsDeniedAt: null, banDisabledAt: null, custom: 1 },
    accessToken: "new-fixture",
  });
  assert.equal(patch.isActive, undefined);
  assert.equal(patch.testStatus, undefined);
  assert.equal(patch.lastError, undefined);
  assert.equal(patch.accessToken, "new-fixture");
  assert.deepEqual(patch.providerSpecificData, {
    googleTermsDeniedAt: "t",
    banDisabledAt: "t",
    custom: 1,
  });
});

test("quota/discovery stop on the first response and a fresh operation reads the durable stop", async () => {
  const blocked = new Set<string>();
  registerConnectionStore({
    getProviderConnectionById: async () => null,
    mergeConnectionProviderSpecificData: async () => {},
    isGoogleTermsAccountDisabled: (id) => blocked.has(id),
    disableGoogleTermsAccount: (id) => {
      blocked.add(id);
    },
  });
  const spy = { calls: 0 };
  const upstream = async () => {
    spy.calls++;
    return Response.json(localized, { status: 403 });
  };
  const guard = googleTermsTransport("agy", "original");
  assert.equal((await guard.send(upstream)).status, 403);
  assert.equal(guard.stopped(), true);
  await guard.send(upstream);
  await googleTermsTransport("antigravity", "original").send(upstream);
  assert.equal(spy.calls, 1);
});

test("an unavailable store cannot convert a provider stop into a retry", async () => {
  const id = "temporary-write-error";
  let writable = false;
  let saved = false;
  registerConnectionStore({
    getProviderConnectionById: async () => null,
    mergeConnectionProviderSpecificData: async () => {},
    isGoogleTermsAccountDisabled: () => saved,
    disableGoogleTermsAccount: () => {
      if (!writable) throw new Error("temporary storage error");
      saved = true;
    },
  });
  let sends = 0;
  const upstream = async () => {
    sends++;
    return Response.json(localized, { status: 403 });
  };
  assert.equal((await googleTermsTransport("agy", id).send(upstream)).status, 403);
  assert.equal((await googleTermsTransport("agy", id).send(upstream)).status, 403);
  writable = true;
  assert.equal((await googleTermsTransport("agy", id).send(upstream)).status, 403);
  assert.equal(saved, true);
  assert.equal(sends, 1);
});
