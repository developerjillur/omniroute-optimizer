import { execFile } from "node:child_process";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { devNull } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// Older drivers without an online backup binding still need a transactional
// snapshot. A filesystem copy can omit committed pages in the source WAL.
export async function backupWithSqliteShell(source, destination, journalMode) {
  const target = path.resolve(destination);
  const database = path.resolve(source);
  if (database === target) throw new Error("A backup requires a separate destination");
  const scratch = await mkdtemp(path.join(path.dirname(target), ".sqlite-backup-"));
  try {
    // The filename in the dot command is constant. Paths from callers are
    // filesystem or argv values only. Ignore interactive startup settings.
    await run(
      "sqlite3",
      [
        "-batch",
        "-bail",
        "-init",
        devNull,
        "-readonly",
        database,
        ".timeout 5000",
        ...(String(journalMode).toLowerCase() === "wal"
          ? ["BEGIN; SELECT rootpage FROM sqlite_schema LIMIT 1;"]
          : []),
        ".backup main snapshot.sqlite",
      ],
      { cwd: scratch, windowsHide: true }
    );
    await rename(path.join(scratch, "snapshot.sqlite"), target);
  } catch (error) {
    if (error.code === "ENOENT" && error.syscall?.startsWith("spawn")) {
      throw new Error("This SQLite driver needs the sqlite3 executable for a file backup", {
        cause: error,
      });
    }
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
