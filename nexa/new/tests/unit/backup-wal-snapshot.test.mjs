import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { backupWithSqliteShell } from "../../src/lib/db/adapters/fileSnapshot.mjs";
import { backupSqliteFile } from "../../bin/cli/sqlite.mjs";

test("WAL backup preserves its starting snapshot while another connection keeps writing", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "backup-wal-snapshot-"));
  const source = path.join(dir, "source.sqlite"),
    copy = path.join(dir, "copy.sqlite");
  const writer = new Database(source);
  t.after(() => {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writer.pragma("journal_mode=WAL");
  writer.exec(
    "CREATE TABLE marker(value INTEGER); INSERT INTO marker VALUES(0); CREATE TABLE padding(bytes BLOB); INSERT INTO padding VALUES(zeroblob(2097152));"
  );
  let writes = 0;
  const backup = Database.prototype.backup;
  t.mock.method(Database.prototype, "backup", function (file, options) {
    return backup.call(this, file, {
      ...options,
      progress(info) {
        if (writes < 5) {
          writer.exec("UPDATE marker SET value=value+1");
          writes++;
        }
        options?.progress?.(info);
        return 32;
      },
    });
  });
  await backupSqliteFile(source, copy);
  const saved = new Database(copy, { readonly: true });
  try {
    assert.equal(saved.pragma("quick_check", { simple: true }), "ok");
    assert.equal(writes, 5);
    assert.equal(writer.prepare("SELECT value FROM marker").get().value, 5);
    assert.equal(saved.prepare("SELECT value FROM marker").get().value, 0);
  } finally {
    saved.close();
  }
});

test("a failed fallback snapshot preserves the destination and releases its private staging directory", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sqlite-fallback-failure-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "previous.sqlite");
  writeFileSync(target, "previous snapshot sentinel");
  await assert.rejects(backupWithSqliteShell(path.join(dir, "missing.sqlite"), target, "wal"));
  assert.equal(readFileSync(target, "utf8"), "previous snapshot sentinel");
  assert.deepEqual(readdirSync(dir), ["previous.sqlite"]);
});
