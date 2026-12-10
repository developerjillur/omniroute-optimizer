import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildEnvironment,
  descendantRss,
  ownedGroupActive,
  waitForOwnedGroupExit,
  vmHeadroom,
  systemBudgetReason,
  runBounded,
} from "./run-bounded-build.mjs";

const GiB = 1024 ** 3;
const healthy = { pressure: 1, headroomBytes: 20 * GiB, diskFreeBytes: 30 * GiB, swapBytes: 0 };
const isolatedBudget = () => null;

test("build defaults replace an inherited large heap without dropping other options", () => {
  const env = buildEnvironment({
    NODE_OPTIONS: "--require=/tmp/shim.cjs --max-old-space-size=16384",
    RAYON_NUM_THREADS: "64",
  });
  assert.equal(env.NODE_OPTIONS, "--require=/tmp/shim.cjs --max-old-space-size=6144");
  assert.equal(env.NEXA_BUILD_WORKERS, "1");
  assert.equal(env.RAYON_NUM_THREADS, "1");
  if (process.platform === "darwin") assert.ok(env.PATH.startsWith("/usr/local/bin:"));
  assert.equal(env.OMNIROUTE_USE_TURBOPACK, "0");
  assert.throws(() => buildEnvironment({ NEXA_BUILD_WORKERS: "13" }));
});
test("memory accounting includes nested build children but excludes other apps", () => {
  assert.equal(descendantRss("10 1 30\n12 11 40\n11 10 50\n99 1 999999", 10), 120 * 1024);
});
test("an exited build group is ignored and another user's group is never signalled", () => {
  assert.equal(ownedGroupActive("11 501 S\n12 501 S", 10, 501), false);
  assert.equal(ownedGroupActive("10 501 S\n10 501 S\n12 0 S", 10, 501), true);
  assert.equal(ownedGroupActive("10 501 Z", 10, 501), false);
  assert.throws(() => ownedGroupActive("10 0 S", 10, 501), /ownership changed/);
});
test("group cleanup waits for delayed worker exits and has a finite deadline", async () => {
  let samples = 0;
  assert.equal(
    await waitForOwnedGroupExit(() => ++samples < 3, { timeoutMs: 100, intervalMs: 1 }),
    true
  );
  assert.equal(samples, 3);
  assert.equal(await waitForOwnedGroupExit(() => true, { timeoutMs: 5, intervalMs: 1 }), false);
});
test("physical memory uses page counts without double-counting purgeable pages", () => {
  assert.equal(
    vmHeadroom(
      "page size of 16384 bytes\nPages free: 100.\nPages inactive: 200.\nPages speculative: 5.\nPages purgeable: 150."
    ),
    305 * 16384
  );
  assert.throws(() => vmHeadroom("percentage free: 60%"), /Cannot measure/);
});
// A marker file proves whether the command ran, and when.
const marked = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bounded-start-"));
  const file = path.join(dir, "started");
  return {
    file,
    started: () => fs.existsSync(file),
    command: `require("node:fs").writeFileSync(${JSON.stringify(file)},"1");process.exit(7)`,
    cleanup() {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.rmdirSync(dir);
    },
  };
};
const low = (gib) => ({ ...healthy, headroomBytes: gib * GiB });

test("preflight depends only on ten GiB of headroom, whatever the limit, pressure, disk or swap", () => {
  const worst = { pressure: 4, headroomBytes: 10 * GiB, diskFreeBytes: 0, swapBytes: 99 * GiB };
  for (const limitMiB of [1, 512, 8192, 100000])
    assert.equal(systemBudgetReason(worst, healthy, limitMiB, true), "");
  assert.match(
    systemBudgetReason({ ...healthy, headroomBytes: 10 * GiB - 1 }, null, 512, true),
    /10.0 GiB/
  );
  assert.equal(systemBudgetReason(null, null, 512, true), "");
});
test("no sample ever gives a reason once the build is running", () => {
  const worst = { pressure: 4, headroomBytes: 0, diskFreeBytes: 0, swapBytes: 99 * GiB };
  assert.equal(systemBudgetReason(worst, healthy, 512), "");
});
test("exactly ten GiB starts the command at once, whatever pressure, disk or swap say", async () => {
  const sleeps = [];
  const result = await runBounded(process.execPath, ["-e", "process.exit(7)"], {
    limitMiB: 512,
    sleep: (ms) => sleeps.push(ms),
    measureBudget: () => ({ pressure: 4, headroomBytes: 10 * GiB, diskFreeBytes: 0, swapBytes: 50 * GiB }),
  });
  assert.equal(result.code, 7);
  assert.equal(result.stopped, false);
  assert.deepEqual(sleeps, []);
});
test("under ten GiB the command waits and starts only after headroom recovers", async (t) => {
  const job = marked();
  const messages = [];
  t.mock.method(console, "error", (line) => messages.push(String(line)));
  const samples = [low(3), low(9.5), low(12)];
  let measured = 0,
    sleeps = 0;
  try {
    const result = await runBounded(process.execPath, ["-e", job.command], {
      limitMiB: 512,
      measureBudget: () => samples[Math.min(measured++, samples.length - 1)],
      sleep: () => {
        assert.equal(job.started(), false);
        sleeps++;
      },
    });
    assert.equal(sleeps, 2);
    assert.equal(measured, 3);
    assert.equal(job.started(), true);
    assert.equal(result.code, 7);
    assert.equal(result.stopped, false);
    assert.deepEqual(messages, [
      "[build-budget] waiting: 3.0 GiB free, 10.0 needed",
      "[build-budget] waiting: 9.5 GiB free, 10.0 needed",
    ]);
  } finally {
    job.cleanup();
  }
});
test("a failed headroom probe while waiting counts as not yet, not as a failure", async (t) => {
  t.mock.method(console, "error", () => {});
  let measured = 0;
  const result = await runBounded(process.execPath, ["-e", "process.exit(6)"], {
    limitMiB: 512,
    sleep: () => {},
    measureBudget() {
      if (++measured < 3) throw Object.assign(new Error("probe timed out"), { code: "ETIMEDOUT" });
      return healthy;
    },
  });
  assert.equal(measured, 3);
  assert.equal(result.code, 6);
  assert.equal(result.stopped, false);
});
test("headroom that never recovers gives up with code 75 and never starts the command", async (t) => {
  const job = marked();
  t.mock.method(console, "error", () => {});
  const sleeps = [];
  try {
    const result = await runBounded(process.execPath, ["-e", job.command], {
      limitMiB: 512,
      waitIntervalMs: 20,
      maxWaitMs: 100,
      sleep: (ms) => sleeps.push(ms),
      measureBudget: () => low(2),
    });
    assert.equal(result.code, 75);
    assert.equal(result.stopped, true);
    assert.equal(result.peakMiB, 0);
    assert.equal(result.limitMiB, 512);
    assert.match(result.reason, /Physical memory headroom stayed below 10.0 GiB/);
    assert.deepEqual(sleeps, [20, 20, 20, 20, 20]);
    assert.equal(job.started(), false);
  } finally {
    job.cleanup();
  }
});
test("the wait defaults to a check every 20 seconds for 45 minutes", async (t) => {
  t.mock.method(console, "error", () => {});
  const sleeps = [];
  const result = await runBounded(process.execPath, ["-e", "process.exit(7)"], {
    limitMiB: 512,
    sleep: (ms) => sleeps.push(ms),
    measureBudget: () => low(1),
  });
  assert.equal(result.code, 75);
  assert.ok(sleeps.every((ms) => ms === 20_000));
  assert.equal(
    sleeps.reduce((sum, ms) => sum + ms, 0),
    45 * 60_000
  );
});
test("successful commands keep their real exit status", async () => {
  const result = await runBounded(process.execPath, ["-e", "process.exit(7)"], {
    limitMiB: 512,
    measureBudget: isolatedBudget,
  });
  assert.equal(result.code, 7);
  assert.equal(result.stopped, false);
});
test("a build over the old RSS limit is not stopped and its peak is reported", async () => {
  const result = await runBounded(
    process.execPath,
    ["-e", "const b=Buffer.alloc(180*1024*1024,1); setTimeout(()=>process.exit(3),700)"],
    { limitMiB: 120, intervalMs: 100, measureBudget: isolatedBudget }
  );
  assert.equal(result.code, 3);
  assert.equal(result.stopped, false);
  assert.equal(result.reason, "");
  assert.equal(result.limitMiB, 120);
  assert.ok(result.peakMiB > 120, `peak ${result.peakMiB} MiB`);
});
test("a pressure, headroom or swap change during the run does not stop it", async () => {
  let measured = 0;
  const result = await runBounded(process.execPath, ["-e", "setTimeout(()=>process.exit(4),500)"], {
    limitMiB: 512,
    intervalMs: 50,
    measureBudget: () =>
      ++measured === 1
        ? healthy
        : { pressure: 4, headroomBytes: GiB, diskFreeBytes: GiB, swapBytes: 50 * GiB },
  });
  assert.equal(result.code, 4);
  assert.equal(result.stopped, false);
  assert.equal(result.reason, "");
});
test("a failing process snapshot during the run does not stop the build", async () => {
  let samples = 0;
  const result = await runBounded(process.execPath, ["-e", "setTimeout(()=>process.exit(5),500)"], {
    limitMiB: 512,
    intervalMs: 40,
    measureBudget: isolatedBudget,
    readProcesses() {
      samples++;
      throw Object.assign(new Error("process sample timed out"), { code: "ETIMEDOUT" });
    },
  });
  assert.ok(samples > 0);
  assert.equal(result.code, 5);
  assert.equal(result.stopped, false);
  assert.equal(result.reason, "");
  assert.equal(result.peakMiB, 0);
});

test("cancellation records a stopped result after the owned group has exited", async () => {
  const timer = setTimeout(() => process.emit("SIGTERM"), 100);
  try {
    const result = await runBounded(process.execPath, ["-e", "setInterval(()=>{},100)"], {
      limitMiB: 512,
      measureBudget: isolatedBudget,
    });
    assert.equal(result.code, 75);
    assert.equal(result.stopped, true);
    assert.equal(result.reason, "Build cancelled");
  } finally {
    clearTimeout(timer);
  }
});

test("a cancelled parent waits for its worker's SIGTERM cleanup without a group-exit race", async () => {
  const worker =
    'process.on("SIGTERM",()=>setTimeout(()=>process.exit(0),100));setInterval(()=>{},100)';
  const parent = `require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(worker)}],{stdio:"ignore"});setInterval(()=>{},100)`;
  const timer = setTimeout(() => process.emit("SIGTERM"), 400);
  try {
    const result = await runBounded(process.execPath, ["-e", parent], {
      limitMiB: 512,
      measureBudget: isolatedBudget,
    });
    assert.equal(result.code, 75);
    assert.equal(result.stopped, true);
    assert.equal(result.reason, "Build cancelled");
  } finally {
    clearTimeout(timer);
  }
});

test("cancelling still stops the native group when the scoped ownership probe times out", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "owned-build-"));
  const ready = path.join(temporary, "worker.pid");
  // Both fixtures have a finite lifespan if the regression returns.
  const worker = `process.on("SIGTERM",()=>{});require("node:fs").writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>{},8000)`;
  const command = `require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(worker)}],{stdio:"ignore"})`;
  const sibling = spawn(process.execPath, ["-e", "setTimeout(()=>{},8000)"], {
    stdio: "ignore",
  });
  const siblingExit = once(sibling, "exit");
  let scoped = 0;
  // Cancel as soon as the worker is up, with every process probe timing out.
  const watcher = setInterval(() => {
    if (fs.existsSync(ready)) process.emit("SIGTERM");
  }, 20);
  try {
    const result = await runBounded(process.execPath, ["-e", command], {
      limitMiB: 512,
      intervalMs: 40,
      measureBudget: isolatedBudget,
      readProcesses(args) {
        if (!fs.existsSync(ready)) return "";
        if (args[0] !== "-axo") {
          assert.ok(args[0] === "-g" || args[0] === "-s");
          scoped++;
        }
        throw Object.assign(new Error("process sample timed out"), {
          code: "ETIMEDOUT",
        });
      },
    });
    assert.equal(result.code, 75);
    assert.equal(result.reason, "Build cancelled");
    assert.ok(scoped > 0);
    assert.equal(result.groupExitVerified, false);
    const pid = Number(fs.readFileSync(ready, "utf8"));
    const active = () => {
      try {
        return !execFileSync("/bin/ps", ["-p", String(pid), "-o", "stat="], {
          encoding: "utf8",
        })
          .trim()
          .startsWith("Z");
      } catch (error) {
        if (error.status === 1) return false;
        throw error;
      }
    };
    assert.equal(await waitForOwnedGroupExit(active), true);
    assert.equal(sibling.exitCode, null);
    assert.equal(sibling.signalCode, null);
    assert.doesNotThrow(() => process.kill(sibling.pid, 0));
  } finally {
    clearInterval(watcher);
    sibling.kill();
    await siblingExit;
    if (fs.existsSync(ready)) fs.unlinkSync(ready);
    fs.rmdirSync(temporary);
  }
});

test("a conflicting group UID permits only the original native child handle to be stopped", async (t) => {
  const groupSignals = t.mock.method(process, "kill", () => {
    throw new Error("Unexpected group signal");
  });
  const timer = setTimeout(() => process.emit("SIGTERM"), 150);
  let result;
  try {
    result = await runBounded(process.execPath, ["-e", "setTimeout(()=>{},1000)"], {
      limitMiB: 512,
      intervalMs: 40,
      measureBudget: isolatedBudget,
      readProcesses(args) {
        if (args[0] === "-axo")
          throw Object.assign(new Error("sample timeout"), {
            code: "ETIMEDOUT",
          });
        return `${args[1]} ${process.getuid() + 1} S`;
      },
    });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(result.code, 75);
  assert.equal(result.reason, "Build cancelled");
  assert.equal(result.signal, "SIGKILL");
  assert.match(result.cleanupError, /ownership changed/);
  assert.equal(groupSignals.mock.callCount(), 0);
});
