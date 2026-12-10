import { spawn, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const GiB = 1024 ** 3;
// The only start condition: this much physical memory free, inactive or speculative.
const START_HEADROOM_BYTES = 10 * GiB;

export function vmHeadroom(vmStat) {
  const pageSize = Number(vmStat.match(/page size of (\d+) bytes/)?.[1]);
  const pages = ["free", "inactive", "speculative"].map((name) =>
    Number(vmStat.match(new RegExp(`Pages ${name}:\\s+(\\d+)\\.`))?.[1])
  );
  if (!Number.isFinite(pageSize) || pageSize <= 0 || pages.some((n) => !Number.isFinite(n)))
    throw Error("Cannot measure physical memory headroom");
  // Purgeable pages overlap active/inactive pages and must not be counted twice.
  return pages.reduce((sum, n) => sum + n, 0) * pageSize;
}

export function readSystemBudget() {
  if (process.platform !== "darwin") return null;
  const run = (file, args) => execFileSync(file, args, { encoding: "utf8", timeout: 2000 });
  const pressure = Number(
    run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]).trim()
  );
  const swapMiB = Number(
    run("/usr/sbin/sysctl", ["vm.swapusage"]).match(/used =\s*([\d.]+)M/)?.[1]
  );
  const disk = fs.statfsSync(os.homedir());
  const result = {
    pressure,
    headroomBytes: vmHeadroom(run("/usr/bin/vm_stat", [])),
    swapBytes: swapMiB * 1024 ** 2,
    diskFreeBytes: Number(disk.bavail) * Number(disk.bsize),
  };
  if (Object.values(result).some((value) => !Number.isFinite(value)))
    throw Error("Cannot measure system build budget");
  return result;
}

// Preflight only. Pressure, disk, swap and the RSS limit never gate a build, and nothing
// stops one that is running. The baseline and limit stay in the signature for callers.
export function systemBudgetReason(sample, baseline, limitMiB, preflight = false) {
  if (!sample || !preflight) return "";
  if (sample.headroomBytes < START_HEADROOM_BYTES)
    return `Physical memory headroom below ${(START_HEADROOM_BYTES / GiB).toFixed(1)} GiB`;
  return "";
}

export function buildEnvironment(env = process.env) {
  const heap = Number(env.NEXA_BUILD_HEAP_MB || 6144);
  const workers = Number(env.NEXA_BUILD_WORKERS || 1);
  if (!Number.isInteger(heap) || heap < 1024 || heap > 6144)
    throw Error("Build heap must be 1024..6144 MiB");
  if (!Number.isInteger(workers) || workers < 1 || workers > 2)
    throw Error("Build workers must be 1 or 2");
  const options = (env.NODE_OPTIONS || "")
    .replace(/--max[-_]old[-_]space[-_]size(?:=|\s+)\d+/g, "")
    .trim();
  return {
    ...env,
    PATH:
      process.platform === "darwin"
        ? `/usr/local/bin:${env.PATH || process.env.PATH || "/usr/bin:/bin"}`
        : env.PATH,
    NODE_OPTIONS: `${options} --max-old-space-size=${heap}`.trim(),
    OMNIROUTE_BUILD_MEMORY_MB: String(heap),
    NEXA_BUILD_WORKERS: String(workers),
    OMNIROUTE_USE_TURBOPACK: "0",
    UV_THREADPOOL_SIZE: "2",
    // SWC's native Rayon pool is independent of Next.js and webpack worker limits.
    RAYON_NUM_THREADS: "1",
  };
}

export function descendantRss(ps, rootPid) {
  const rows = ps
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 3 && r.every(Number.isFinite));
  const owned = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, parent] of rows)
      if (owned.has(parent) && !owned.has(pid)) {
        owned.add(pid);
        changed = true;
      }
  }
  return rows.filter(([pid]) => owned.has(pid)).reduce((sum, row) => sum + row[2] * 1024, 0);
}

export function ownedGroupActive(ps, groupPid, userId) {
  const members = ps
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((row) => row.length === 3 && Number(row[0]) === groupPid && !row[2].startsWith("Z"));
  if (members.some((row) => Number(row[1]) !== userId))
    throw Error("Build group ownership changed");
  return members.length > 0;
}

export async function waitForOwnedGroupExit(isActive, { timeoutMs = 2000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (isActive()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return true;
}

export async function runBounded(
  command,
  args,
  {
    env = process.env,
    limitMiB = Number(env.NEXA_BUILD_RSS_MB || 8192),
    intervalMs = 1000,
    waitIntervalMs = 20_000,
    maxWaitMs = 45 * 60_000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    measureBudget = readSystemBudget,
    readProcesses = (args) => execFileSync("/bin/ps", args, { encoding: "utf8", timeout: 2000 }),
  } = {}
) {
  // limitMiB is accepted and reported but no longer limits anything.
  if (!command || !Number.isFinite(limitMiB) || limitMiB <= 0)
    throw Error("A command and positive RSS limit are required");
  // Wait for headroom. Elapsed time is counted in sleeps so a stubbed sleep runs instantly.
  const needed = (START_HEADROOM_BYTES / GiB).toFixed(1);
  for (let waitedMs = 0; ; waitedMs += waitIntervalMs) {
    let free = "unknown";
    let waiting;
    try {
      const sample = measureBudget();
      waiting = systemBudgetReason(sample, null, limitMiB, true) !== "";
      if (sample) free = (sample.headroomBytes / GiB).toFixed(1);
    } catch {
      // A failed probe is "not yet", never a failure.
      waiting = true;
    }
    if (!waiting) break;
    if (waitedMs >= maxWaitMs) {
      const report = {
        code: 75,
        signal: null,
        peakMiB: 0,
        limitMiB,
        stopped: true,
        reason: `Physical memory headroom stayed below ${needed} GiB`,
      };
      console.error(`[build-budget] ${JSON.stringify(report)}`);
      return report;
    }
    console.error(`[build-budget] waiting: ${free} GiB free, ${needed} needed`);
    await sleep(waitIntervalMs);
  }
  const child = spawn("/usr/bin/nice", ["-n", "10", command, ...args], {
    env: buildEnvironment(env),
    detached: true,
    stdio: "inherit",
  });
  let peakBytes = 0,
    stopped = false,
    reason = "";
  const groupPid = child.pid;
  const groupActive = () => {
    // Darwin selects a process group by leader; on Linux detached children lead a new session.
    const selector = process.platform === "darwin" ? "-g" : "-s";
    let rows;
    try {
      rows = readProcesses([selector, String(groupPid), "-o", "pgid=,uid=,stat="]);
    } catch (error) {
      if (
        error.status === 1 &&
        !String(error.stdout || "").trim() &&
        !String(error.stderr || "").trim()
      )
        return false;
      // A failed OS probe is unknown; the pinned native child still owns the group ID.
      if (error.code || error.status !== undefined) return null;
      throw error;
    }
    return ownedGroupActive(rows, groupPid, process.getuid());
  };
  let cleanupError;
  const stop = (why) => {
    if (stopped) return;
    stopped = true;
    reason = why;
    // The detached leader is our direct, same-UID spawn. Keep this single cancellation
    // callback synchronous through escalation so libuv cannot reap it between signals.
    // Even an exited leader holds its PID until reaped, preventing group ID reuse.
    if (
      !Number.isSafeInteger(groupPid) ||
      groupPid <= 1 ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return;
    console.error(`[build-budget] ${why}; stopping only this build process group`);
    const signal = (name) => {
      try {
        process.kill(-groupPid, name);
      } catch (error) {
        if (error.code === "ESRCH") return;
        if (error.code === "EPERM" && groupActive() === false) return;
        throw error;
      }
    };
    try {
      if (groupActive() === false) return;
      signal("SIGTERM");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      const deadline = Date.now() + 2000;
      let active = groupActive();
      while (active !== false && Date.now() < deadline) {
        // A timed-out ownership query cannot safely shorten the workers' grace period.
        Atomics.wait(wait, 0, 0, Math.min(deadline - Date.now(), active === null ? 2000 : 50));
        if (active !== null) active = groupActive();
      }
      if (active !== false) signal("SIGKILL");
    } catch (error) {
      // An explicit ownership mismatch must never turn into a group signal.
      // The positive native handle still refers to the direct child we started.
      cleanupError = error.message;
      child.kill("SIGKILL");
    }
  };
  const cancel = () => stop("Build cancelled");
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  // Only the final report's peak comes from here; nothing stops a running build.
  const timer = setInterval(() => {
    try {
      const rss = descendantRss(readProcesses(["-axo", "pid=,ppid=,rss="]), child.pid);
      peakBytes = Math.max(peakBytes, rss);
    } catch {
      // A failed sample keeps the last peak.
    }
  }, intervalMs);
  const result = await new Promise((resolve) => {
    child.once("error", (e) => resolve({ code: 1, error: e.code }));
    child.once("exit", (code, signal) => resolve({ code: code ?? 1, signal }));
  });
  clearInterval(timer);
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
  let groupExitVerified;
  if (stopped && !cleanupError && Number.isSafeInteger(groupPid)) {
    let visible = true;
    try {
      const exited = await waitForOwnedGroupExit(() => {
        const active = groupActive();
        if (active === null) visible = false;
        return active === true;
      });
      groupExitVerified = visible && exited;
    } catch (error) {
      cleanupError = error.message;
    }
  }
  const report = {
    ...result,
    ...(groupExitVerified !== undefined ? { groupExitVerified } : {}),
    ...(cleanupError ? { cleanupError } : {}),
    code: stopped ? 75 : result.code,
    peakMiB: Math.ceil(peakBytes / 1024 ** 2),
    limitMiB,
    stopped,
    reason,
  };
  console.log(`[build-budget] ${JSON.stringify(report)}`);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.shift() !== "--") throw Error("Usage: run-bounded-build.mjs -- command [args]");
  const result = await runBounded(args.shift(), args);
  process.exitCode = result.code;
}
