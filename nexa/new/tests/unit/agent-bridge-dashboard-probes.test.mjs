import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

test("dashboard polls share bounded host probes while counters and explicit refresh stay current", async (t) => {
  if (process.getuid) t.mock.method(process, "getuid", () => 1001);
  const isWindows = process.platform === "win32";
  const linuxAnchor = "/usr/local/share/ca-certificates/omniroute-mitm.crt";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-dashboard-fixture-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.DATA_DIR = dir;
  process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
  process.env.MITM_ROOT_CA_ENABLED = "true";
  const certDir = path.join(dir, "mitm");
  fs.mkdirSync(certDir);
  const certPath = path.join(certDir, "ca.crt");
  fs.writeFileSync(certPath, Buffer.from("fixture-cert").toString("base64"));
  fs.writeFileSync(path.join(certDir, ".mitm.pid"), String(process.pid));
  const counts = { sync: 0, async: 0, cert: 0, sudo: 0, which: 0, ps: 0, hosts: 0, detects: 0 };
  const commandLine = process.execPath + " " + path.join(process.cwd(), "src/mitm/server.cjs");
  const fingerprint = crypto.createHash("sha1").update("fixture-cert").digest("hex").toUpperCase();
  let trusted = true,
    passwordRequired = true,
    sudoSpawnError = null,
    processError = false,
    foreignProcess = false;
  function probe(cmd) {
    if (cmd === "which") {
      counts.which++;
      return "sudo";
    }
    if (cmd === "sudo") {
      counts.sudo++;
      if (passwordRequired) throw Object.assign(new Error("fixture password needed"), { code: 1 });
      return "";
    }
    if (cmd === "security" || cmd === "certutil") {
      counts.cert++;
      if (!trusted) throw Object.assign(new Error("not found"), { code: 1 });
      return fingerprint;
    }
    if (cmd === "ps" || cmd === "powershell.exe") {
      counts.ps++;
      if (processError) throw new Error("fixture process inspection timed out");
      return foreignProcess ? "another binary" : commandLine;
    }
    throw new Error("unexpected fixture subprocess: " + cmd);
  }
  // The fake commands have a known cost. No real privilege or keychain command runs.
  t.mock.method(childProcess, "execFileSync", (cmd) => {
    counts.sync++;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35);
    return probe(cmd);
  });
  t.mock.method(childProcess, "execFile", (cmd, ...args) => {
    counts.async++;
    if (cmd === "sudo" && sudoSpawnError) {
      throw Object.assign(new Error("fixture sudo spawn failure"), { code: sudoSpawnError });
    }
    const cb = args.at(-1);
    setTimeout(() => {
      let value;
      try {
        value = probe(cmd);
      } catch (err) {
        cb(err, "", "");
        return;
      }
      cb(null, value, "");
    }, 35);
    return new EventEmitter();
  });
  const originalRead = fs.readFileSync;
  t.mock.method(fs, "readFileSync", function (file, ...args) {
    if (file === linuxAnchor) {
      counts.cert++;
      return Buffer.from(trusted ? "fixture-cert" : "other").toString("base64");
    }
    if (file === "/etc/hosts" || String(file).endsWith("\\etc\\hosts")) {
      counts.hosts++;
      return "127.0.0.1 api.anthropic.com\n::1 api.anthropic.com\n";
    }
    return originalRead.call(this, file, ...args);
  });
  const exists = fs.existsSync;
  t.mock.method(fs, "existsSync", function (file) {
    if (file === linuxAnchor || file === "/usr/local/share/ca-certificates") return true;
    if (String(file).endsWith("/usr/local/bin/claude")) {
      counts.detects++;
      return true;
    }
    return exists.call(this, file);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { GET } = await import("../../src/app/api/tools/agent-bridge/state/route.ts");
  await import("../../src/mitm/manager.runtime.ts");
  const db = await import("../../src/lib/db/agentBridgeState.ts");
  db.upsertAgentBridgeState({ agent_id: "claude-code", dns_enabled: true });
  const url = "http://127.0.0.1/api/tools/agent-bridge/state";
  const get = async (suffix = "") => {
    const response = await GET(new Request(url + suffix));
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    return json;
  };
  let last = performance.now(),
    gap = 0;
  const heartbeat = setInterval(() => {
    const now = performance.now();
    gap = Math.max(gap, now - last);
    last = now;
  }, 4);
  const start = performance.now();
  let first, second, warm;
  try {
    [first, second] = await Promise.all([get(), get()]);
    fs.writeFileSync(path.join(certDir, "stats.json"), JSON.stringify({ interceptedRequests: 17 }));
    warm = await get();
    await delay(8);
  } finally {
    clearInterval(heartbeat);
  }
  const automatic = { ...counts };
  t.diagnostic(
    JSON.stringify({
      requests: 3,
      fakeCommandLatencyMs: 35,
      elapsedMs: Math.round(performance.now() - start),
      maxHeartbeatGapMs: Math.round(gap),
      ...automatic,
    })
  );
  assert.equal(warm.server.interceptedCount, 17);
  assert.deepEqual(first.server, first.serverState);
  assert.deepEqual(first.agents, second.agents);
  assert.equal(first.server.running, true);
  assert.equal(first.server.dnsConfigured, true);
  assert.equal(automatic.sync, 0, "poll used synchronous subprocesses");
  assert.equal(automatic.detects, 1, "installation probes should be shared");
  assert.equal(automatic.sudo, isWindows ? 0 : 1, "the sudo probe should be shared");
  assert.equal(automatic.which, 0, "the sudo binary check should not spawn a second executable");
  if (process.platform === "darwin") {
    assert.equal(first.server.certTrusted, true);
    assert.equal(automatic.cert, 1, "the read-only trust probe should be shared");
  }
  assert.equal(automatic.hosts, 3, "each request should read one consistent hosts snapshot");
  assert.equal(
    automatic.ps,
    2,
    "overlapping PID ownership reads should share one lookup and the following poll should verify again"
  );
  passwordRequired = false;
  trusted = false;
  const manual = await get("?refresh=1");
  assert.equal(manual.server.needsSudoPassword, false);
  assert.equal(manual.server.certTrusted, false);
  trusted = true;
  fs.writeFileSync(
    certPath,
    Buffer.from("replacement-certificate-with-another-size").toString("base64")
  );
  const replaced = await get();
  if (process.platform === "darwin") {
    assert.equal(replaced.server.certTrusted, false, "replacement must be verified by fingerprint");
    assert.equal(counts.cert, 3);
  }
  const { isSudoPasswordRequired } = await import("../../src/mitm/dns/dnsConfig.ts");
  const { checkCertInstalled } = await import("../../src/mitm/cert/install.ts");
  const beforeActions = { ...counts };
  passwordRequired = true;
  assert.equal(isSudoPasswordRequired(), !isWindows);
  if (!isWindows)
    assert.ok(
      counts.sync > beforeActions.sync,
      "privileged callers still verify sudo independently"
    );
  if (process.platform === "darwin") {
    await checkCertInstalled(certPath);
    assert.equal(
      counts.cert,
      beforeActions.cert + 1,
      "privileged trust verification bypasses dashboard caching"
    );
  }
  processError = true;
  assert.equal((await GET(new Request(url))).status, 500);
  assert.equal(fs.readFileSync(path.join(certDir, ".mitm.pid"), "utf8"), String(process.pid));
  processError = false;
  assert.equal((await get()).server.running, true);
  const priorSudo = counts.sudo;
  const later = Date.now() + 31_000;
  const now = t.mock.method(Date, "now", () => later);
  try {
    const expired = await get();
    assert.equal(expired.server.needsSudoPassword, !isWindows);
    assert.equal(counts.sudo, priorSudo + (isWindows ? 0 : 1), "automatic polls recheck after 30s");
  } finally {
    now.mock.restore();
  }
  foreignProcess = true;
  assert.equal((await get()).server.running, false);
  assert.equal(
    fs.existsSync(path.join(certDir, ".mitm.pid")),
    false,
    "confirmed foreign PID should be discarded"
  );
  const stat = fs.statSync;
  t.mock.method(fs, "statSync", function (file, ...args) {
    if (file === certPath)
      throw Object.assign(new Error("fixture permission denied"), { code: "EACCES" });
    return stat.call(this, file, ...args);
  });
  const inaccessible = await get();
  assert.equal(inaccessible.server.certExists, false);
  assert.equal(inaccessible.server.certTrusted, false);
  if (!isWindows) {
    sudoSpawnError = "EPERM";
    assert.equal((await get("?refresh=1")).server.needsSudoPassword, true);
    sudoSpawnError = "ENOENT";
    assert.equal((await get("?refresh=1")).server.needsSudoPassword, false);
  }
});
