import assert from "node:assert/strict";
import test from "node:test";
import { restartLargeActiveWal, type WalCheckpointOutcome } from "../../src/lib/db/walMaintenance";
import type { SqliteAdapter } from "../../src/lib/db/adapters/types";

const MB = 1024 * 1024;
function passive(logFrames: number): WalCheckpointOutcome {
  return { ok: true, busy: false, skipped: false, logFrames, checkpointedFrames: 0, error: null };
}

function fixture(fail = false) {
  let timeout = 2000;
  const duringCheckpoint: number[] = [];
  const db = {
    pragma(sql: string) {
      if (sql === "page_size") return 4096;
      if (sql === "busy_timeout") return timeout;
      if (sql.startsWith("busy_timeout = ")) {
        timeout = Number(sql.split(" = ")[1]);
        return [];
      }
      assert.equal(sql, "wal_checkpoint(RESTART)");
      duringCheckpoint.push(timeout);
      if (fail) throw new Error("checkpoint failed");
      return [{ busy: 1, log: 800, checkpointed: 4 }];
    },
  } as Pick<SqliteAdapter, "pragma">;
  return { db: db as SqliteAdapter, duringCheckpoint, timeout: () => timeout };
}

test("retained WAL space alone never starts a blocking maintenance checkpoint", () => {
  const { db, duringCheckpoint } = fixture();
  assert.equal(restartLargeActiveWal(db, 300 * MB, 256 * MB, passive(10)), null);
  assert.deepEqual(duringCheckpoint, []);
});

test("a reader can keep a large WAL pinned without consuming the request busy timeout", () => {
  const { db, duringCheckpoint, timeout } = fixture();
  assert.equal(restartLargeActiveWal(db, 4 * MB, MB, passive(800))?.busy, true);
  assert.deepEqual(duringCheckpoint, [0]);
  assert.equal(timeout(), 2000);
});

test("a checkpoint error leaves the application's original busy timeout in effect", () => {
  const { db, duringCheckpoint, timeout } = fixture(true);
  assert.match(restartLargeActiveWal(db, 4 * MB, MB, passive(800))?.error ?? "", /failed/);
  assert.deepEqual(duringCheckpoint, [0]);
  assert.equal(timeout(), 2000);
});
