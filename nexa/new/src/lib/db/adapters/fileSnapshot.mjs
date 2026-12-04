import { mkdtemp, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const busyTimeoutMs = 5_000;

function isBusy(error) {
  // node:sqlite exposes extended SQLite result codes through errcode.
  return (
    /^(?:SQLITE_BUSY|SQLITE_LOCKED)(?:_|$)/.test(error?.code) ||
    (Number.isInteger(error?.errcode) && [5, 6].includes(error.errcode & 0xff))
  );
}

async function writeSnapshot(source, staged) {
  const sqlite = process.getBuiltinModule("node:sqlite");
  if (typeof sqlite?.backup !== "function") {
    // Older Bun has no node:sqlite backup binding. Keep its physical backup
    // disk-backed through SQLite's own snapshot transaction.
    if (!globalThis.Bun?.SQL) throw new Error("This SQLite runtime has no file snapshot binding");
    const reader = new Bun.SQL({
      adapter: "sqlite",
      filename: source,
      readonly: true,
      create: false,
    });
    try {
      await reader.unsafe("PRAGMA busy_timeout=0");
      await reader.unsafe("VACUUM INTO ?", [staged]);
    } finally {
      await reader.close();
    }
    return;
  }

  const reader = new sqlite.DatabaseSync(source, { readOnly: true });
  try {
    // Keep waits off the serving thread. The outer retry opens a fresh reader.
    reader.exec("PRAGMA busy_timeout=0");
    if (reader.prepare("PRAGMA journal_mode").get().journal_mode === "wal") {
      // Pin a read view before incremental page copies; later commits belong
      // to the next backup. Rollback-journal readers avoid a long-held lock.
      reader.exec("BEGIN; SELECT rootpage FROM sqlite_schema LIMIT 1");
    }
    await sqlite.backup(reader, staged);
    // Publish a standalone database that a read-only restore can open without
    // a writable directory for recreating WAL and SHM sidecars.
    const copy = new sqlite.DatabaseSync(staged);
    try {
      copy.exec("PRAGMA journal_mode=DELETE");
    } finally {
      copy.close();
    }
  } finally {
    reader.close();
  }
}

export async function backupFileSnapshot(source, destination) {
  const target = path.resolve(destination);
  const database = path.resolve(source);
  const original = await stat(database);
  const existing = await stat(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing && original.dev === existing.dev && original.ino === existing.ino)
    throw new Error("A backup requires a separate destination");

  const deadline = performance.now() + busyTimeoutMs;
  for (;;) {
    const scratch = await mkdtemp(path.join(path.dirname(target), ".sqlite-backup-"));
    const staged = path.join(scratch, "snapshot.sqlite");
    try {
      await writeSnapshot(database, staged);
      await rename(staged, target);
      return;
    } catch (error) {
      const remaining = deadline - performance.now();
      if (!isBusy(error) || remaining <= 0) throw error;
      await delay(Math.min(50, remaining));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}
