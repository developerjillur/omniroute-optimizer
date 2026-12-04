import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectCompiledCountRoute, inspectCompiledBridgeLifecycle, inspectUpstreamDnsShim } from "./bridge-gate.mjs";

const route =
  "f?.countTokens?.({model:b.model,body:d,credentials:c,clientHeaders:Object.fromEntries(a.headers.entries()),signal:a.signal,log:r})";
test("Webpack count route preserves native headers and request cancellation", () => {
  assert.equal(inspectCompiledCountRoute(route), true);
});

test("matches expanded credentials while requiring headers and signal from the same request", () => {
  const expanded = route.replace(
    "credentials:c,",
    'credentials:{...c,apiKey:c.apiKey??void 0,accessToken:c.accessToken??void 0,refreshToken:"refreshToken"in c?c.refreshToken??void 0:void 0,expiresAt:"expiresAt"in c?c.expiresAt??void 0:void 0},'
  );
  assert.equal(inspectCompiledCountRoute(expanded), true);
  assert.equal(inspectCompiledCountRoute(expanded.replace("signal:a.signal", "signal:b.signal")), false);
  assert.equal(inspectCompiledCountRoute(expanded.replace("},clientHeaders:", "}});other({clientHeaders:")), false);
});

function compiledModules() {
  const root = "package/dist/src/mitm/";
  return {
    [root + "manager.js"]: 'export { startMitm } from "./manager-chunk.js";',
    [root + "manager-chunk.js"]:
      'import "./shared.js"; function startMitm() { getBridgeProcessState(); waitForBridgeReady(child); isOwnedBridgePid(pid); terminateBridgeChild(child); }',
    [root + "processLifecycle.js"]:
      'export { getBridgeProcessState, waitForBridgeReady, isOwnedBridgePid, terminateBridgeChild } from "./shared.js";',
    [root + "shared.js"]:
      'const key=Symbol.for("omniroute.mitm.process-lifecycle.v1"); child.exitCode; child.signalCode; child.once("exit", onExit); child.kill("SIGTERM"); child.kill("SIGKILL");',
  };
}

test("compiled ESM Bridge entries must reach the same lifecycle implementation", () => {
  assert.equal(inspectCompiledBridgeLifecycle(compiledModules()), true);
});

test("a missing reachable chunk remains a package failure", () => {
  const modules = compiledModules();
  delete modules["package/dist/src/mitm/shared.js"];
  assert.throws(() => inspectCompiledBridgeLifecycle(modules), /Missing or unsafe/);
});

test("an unreferenced lifecycle decoy cannot satisfy the compiled contract", () => {
  const modules = compiledModules();
  modules["package/dist/src/mitm/manager-chunk.js"] =
    "getBridgeProcessState(); waitForBridgeReady(child); isOwnedBridgePid(pid); terminateBridgeChild(child);";
  assert.equal(inspectCompiledBridgeLifecycle(modules), false);
});

test("compiled lifecycle cannot escape its reviewed module directory", () => {
  const modules = compiledModules();
  modules["package/dist/src/mitm/manager.js"] = 'import "../outside.js";';
  assert.throws(() => inspectCompiledBridgeLifecycle(modules), /Missing or unsafe/);
});

test("compiled Bridge stop and ownership requirements remain fail closed", () => {
  for (const missing of [
    'child.kill("SIGKILL")',
    'child.once("exit", onExit)',
    "child.exitCode",
    "child.signalCode",
  ]) {
    const modules = compiledModules();
    modules["package/dist/src/mitm/shared.js"] = modules["package/dist/src/mitm/shared.js"].replace(
      missing,
      ""
    );
    assert.equal(inspectCompiledBridgeLifecycle(modules), false);
  }
  for (const name of [
    "getBridgeProcessState",
    "waitForBridgeReady",
    "isOwnedBridgePid",
    "terminateBridgeChild",
  ]) {
    const modules = compiledModules();
    modules["package/dist/src/mitm/manager-chunk.js"] = modules[
      "package/dist/src/mitm/manager-chunk.js"
    ].replace(new RegExp(name + "\\([^)]*\\);"), "");
    assert.equal(inspectCompiledBridgeLifecycle(modules), false);
  }
});
test("count route without headers or cancellation still fails the contract", () => {
  assert.equal(
    inspectCompiledCountRoute(
      route.replace("clientHeaders:Object.fromEntries(a.headers.entries()),", "")
    ),
    false
  );
  assert.equal(inspectCompiledCountRoute(route.replace("signal:a.signal,", "")), false);
  assert.equal(inspectCompiledCountRoute('R.c("server/chunks/route-123.js")'), false);
});

test("live diagnostics distinguish missing, custom and version-matched upstream DNS shims", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-dns-inspect-"));
  const shim = path.join(dir, "bridge-upstream-dns.cjs");
  t.after(() => {
    fs.rmSync(shim, { force: true });
    fs.rmdirSync(dir);
  });
  assert.equal(inspectUpstreamDnsShim(dir).state, "missing");
  fs.writeFileSync(shim, "custom resolver");
  assert.equal(inspectUpstreamDnsShim(dir).state, "different");
  assert.equal(fs.readFileSync(shim, "utf8"), "custom resolver");
  fs.copyFileSync(new URL("./bridge-upstream-dns.cjs", import.meta.url), shim);
  assert.equal(inspectUpstreamDnsShim(dir).state, "matched");
});
