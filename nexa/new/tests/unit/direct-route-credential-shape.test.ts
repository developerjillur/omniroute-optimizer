import assert from "node:assert/strict";
import test from "node:test";

import { hasMaterializedCredentials } from "../../src/app/api/v1/_shared/keyScopedRoute.ts";

test("direct providers accept both token-bearing and anonymous materialized connections", () => {
  assert.equal(hasMaterializedCredentials({ accessToken: "sample-token" }), true);
  assert.equal(hasMaterializedCredentials({ apiKey: "sample-key" }), true);
  assert.equal(
    hasMaterializedCredentials({ authType: "none", apiKey: null, accessToken: null }),
    true
  );
});

test("a routing decision without credentials cannot be dispatched as a connection", () => {
  for (const selection of [
    null,
    { allExpired: true },
    { allRateLimited: true },
    { waitingForCapacity: true },
    { blockedByKeyPolicy: true },
    { exclusiveLease: {}, connectionId: "lease-only" },
    { apiKey: true },
  ]) {
    assert.equal(hasMaterializedCredentials(selection), false);
  }
});
