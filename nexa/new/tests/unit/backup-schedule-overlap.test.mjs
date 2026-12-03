import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { runBackupScheduleTick } from "../../src/lib/jobs/backupScheduleJob.ts";

test("a long scheduled backup cannot overlap a second matching minute", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-overlap-"));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(
    path.join(dir, "backup-schedule.json"),
    JSON.stringify({ enabled: true, cron: "0 3 * * *" })
  );
  const db = new Database(path.join(dir, "storage.sqlite"));
  db.exec("CREATE TABLE jobs(id)");
  db.close();
  let started, release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  let calls = 0;
  t.mock.method(Database.prototype, "backup", async function () {
    calls++;
    started();
    if (calls === 1) await pending;
  });
  const a = runBackupScheduleTick(new Date(2026, 11, 1, 3, 0));
  try {
    await entered;
    assert.equal(await runBackupScheduleTick(new Date(2026, 11, 2, 3, 0)), false);
    assert.equal(calls, 1);
  } finally {
    release();
    await a;
  }
  assert.equal(await runBackupScheduleTick(new Date(2026, 11, 3, 3, 0)), true);
  assert.equal(calls, 2);
});
