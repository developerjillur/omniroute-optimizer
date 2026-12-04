import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { backupFileSnapshot } from "../../src/lib/db/adapters/fileSnapshot.mjs";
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
  await assert.rejects(backupFileSnapshot(path.join(dir, "missing.sqlite"), target));
  assert.equal(readFileSync(target, "utf8"), "previous snapshot sentinel");
  const corrupt = path.join(dir, "corrupt.sqlite");
  writeFileSync(corrupt, "this is not a valid SQLite header");
  await assert.rejects(backupFileSnapshot(corrupt, target));
  assert.equal(readFileSync(target, "utf8"), "previous snapshot sentinel");
  assert.deepEqual(readdirSync(dir).sort(), ["corrupt.sqlite", "previous.sqlite"]);
});

test("file snapshot pins the committed WAL view before copying rowids and FTS pages", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "snapshot-fts-wal-"));
  const source = path.join(dir, "db.sqlite");
  const target = path.join(dir, "backup.sqlite");
  const writer = new Database(source);
  t.after(() => {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writer.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    PRAGMA user_version=13;
    PRAGMA application_id=97421;
    CREATE TABLE docs(body TEXT);
    INSERT INTO docs(rowid, body) VALUES(71, 'kiwi');
    CREATE VIRTUAL TABLE search USING fts5(body, content=docs);
    INSERT INTO search(rowid, body) SELECT rowid, body FROM docs;
    CREATE TABLE padding(block BLOB);
    INSERT INTO padding VALUES(zeroblob(2097152));
  `);
  const binding = process.getBuiltinModule("node:sqlite");
  const backup = binding.backup;
  t.mock.method(binding, "backup", (reader, out) => {
    writer.exec(`BEGIN; INSERT INTO docs(rowid, body) VALUES(97, 'guava');
                 INSERT INTO search(rowid, body) VALUES(97, 'guava'); COMMIT;`);
    return backup(reader, out, { rate: 32 });
  });
  await backupFileSnapshot(source, target);
  const saved = new Database(target, { readonly: true });
  try {
    assert.equal(saved.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(saved.prepare("SELECT rowid, body FROM docs").all(), [
      { rowid: 71, body: "kiwi" },
    ]);
    assert.equal(saved.pragma("user_version", { simple: true }), 13);
    assert.equal(saved.pragma("application_id", { simple: true }), 97421);
    assert.equal(saved.pragma("journal_mode", { simple: true }), "delete");
    assert.deepEqual(
      saved.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY name").all(),
      writer.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY name").all()
    );
    assert.equal(
      saved.prepare("SELECT rowid FROM search WHERE search MATCH 'kiwi'").get().rowid,
      71
    );
    assert.equal(
      saved.prepare("SELECT rowid FROM search WHERE search MATCH 'guava'").get(),
      undefined
    );
    assert.equal(
      writer.prepare("SELECT rowid FROM search WHERE search MATCH 'guava'").get().rowid,
      97
    );
  } finally {
    saved.close();
  }
});

test("file snapshot yields and retries when a transient SQLite lock clears", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "snapshot-retry-"));
  const source = path.join(dir, "db.sqlite");
  const target = path.join(dir, "backup.sqlite");
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const writer = new DatabaseSync(source);
  t.after(() => {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writer.exec(
    "PRAGMA journal_mode=DELETE; CREATE TABLE doc(id); BEGIN EXCLUSIVE; INSERT INTO doc VALUES(42)"
  );
  const unlock = setTimeout(() => writer.exec("COMMIT"), 90);
  try {
    await backupFileSnapshot(source, target);
    const saved = new Database(target, { readonly: true });
    try {
      assert.deepEqual(saved.prepare("SELECT id FROM doc").all(), [{ id: 42 }]);
    } finally {
      saved.close();
    }
  } finally {
    clearTimeout(unlock);
  }
});
