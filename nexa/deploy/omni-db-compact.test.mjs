import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "omni-db-compact.cjs");
const { compact, settingsToWrite, RETENTION_DAYS } = createRequire(import.meta.url)(script);

const DAY = 86400000;
const NOW = Date.parse("2026-12-06T16:45:00.000Z");
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-db-compact-"));
  const file = path.join(dir, "storage.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE key_value (namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY (namespace, key));
    CREATE TABLE conversation_turn_nodes (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);
    CREATE TABLE agentic_conversations (id TEXT PRIMARY KEY, last_seen_at TEXT NOT NULL);
    CREATE TABLE quota_snapshots (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT);
    CREATE TABLE usage_history (id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL);
  `);
  const kv = db.prepare("INSERT INTO key_value VALUES ('databaseSettings', ?, ?)");
  kv.run("retention.conversationTurnNodes", "30");
  kv.run("cacheSize", "16384");
  kv.run("retention.callLogs", "90");
  db.prepare("INSERT INTO key_value VALUES ('settings', 'cacheSize', '\"untouched\"')").run();

  const node = db.prepare("INSERT INTO conversation_turn_nodes VALUES (?, ?, 'user', ?, ?)");
  node.run("old-1", "conv-old", iso(40), iso(8));
  node.run("old-2", "conv-old", iso(40), iso(30));
  node.run("edge-keep", "conv-live", iso(40), iso(6.9));
  node.run("new-1", "conv-live", iso(1), iso(0.1));
  const conv = db.prepare("INSERT INTO agentic_conversations VALUES (?, ?)");
  conv.run("conv-old", iso(8)); // every node is past the window: orphaned, removed
  conv.run("conv-live", iso(20)); // old itself, but it still has nodes: kept
  conv.run("conv-recent-empty", iso(1)); // no nodes, inside the window: kept
  const snap = db.prepare("INSERT INTO quota_snapshots (created_at, payload) VALUES (?, ?)");
  const filler = "x".repeat(4000);
  for (let i = 0; i < 300; i += 1) snap.run(iso(15 + i / 100), filler);
  snap.run(iso(13.9), "keep");
  snap.run(iso(0.5), "keep");
  db.prepare("INSERT INTO usage_history (timestamp) VALUES (?)").run(iso(200));
  db.close();
  return { dir, file };
}

test("writes the settings, deletes only rows past the new retention and leaves a sound, smaller file", () => {
  const { dir, file } = fixture();
  try {
    const sizeBefore = fs.statSync(file).size;
    const result = compact(file, undefined, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.driver, "node:sqlite");
    assert.equal(result.integrity, "ok");
    assert.deepEqual(result.deleted, {
      conversation_turn_nodes: 2,
      agentic_conversations: 1,
      quota_snapshots: 300,
    });
    assert.ok(fs.statSync(file).size < sizeBefore, "VACUUM must shrink the file after 300 big rows are gone");

    const db = new DatabaseSync(file);
    const ids = (sql) => db.prepare(sql).all().map((row) => Object.values(row)[0]);
    assert.deepEqual(ids("SELECT id FROM conversation_turn_nodes ORDER BY id"), ["edge-keep", "new-1"]);
    assert.deepEqual(ids("SELECT id FROM agentic_conversations ORDER BY id"), ["conv-live", "conv-recent-empty"]);
    assert.deepEqual(ids("SELECT payload FROM quota_snapshots ORDER BY id"), ["keep", "keep"]);
    // usage_history is only given a retention; the service's own cleanup rolls it up before deleting.
    assert.equal(ids("SELECT COUNT(*) FROM usage_history")[0], 1);

    const stored = Object.fromEntries(
      db
        .prepare("SELECT key, value FROM key_value WHERE namespace = 'databaseSettings'")
        .all()
        .map((row) => [row.key, JSON.parse(row.value)])
    );
    for (const [key, value] of Object.entries(settingsToWrite())) assert.equal(stored[key], value, key);
    assert.equal(stored["retention.conversationTurnNodes"], RETENTION_DAYS.conversationTurnNodes);
    assert.equal(stored["retention.callLogs"], 90, "a setting this tool does not own stays as it was");
    assert.equal(
      db.prepare("SELECT value FROM key_value WHERE namespace = 'settings' AND key = 'cacheSize'").get().value,
      '"untouched"',
      "only the databaseSettings namespace is written"
    );
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a second run deletes nothing more and still passes its checks", () => {
  const { dir, file } = fixture();
  try {
    compact(file, undefined, NOW);
    const again = compact(file, undefined, NOW);
    assert.equal(again.ok, true);
    assert.deepEqual(again.deleted, { conversation_turn_nodes: 0, agentic_conversations: 0, quota_snapshots: 0 });
    assert.deepEqual(again.rowsBefore, again.rowsAfter);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the command line reports the result, and refuses a missing database with exit 2", () => {
  const { dir, file } = fixture();
  try {
    const out = execFileSync(process.execPath, [script, file], { encoding: "utf8" });
    assert.match(out, /integrity_check: ok \| foreign_key_check rows: 0/);
    assert.match(out, /OK \d+ MiB -> \d+ MiB/);
    const missing = spawnSync(process.execPath, [script, path.join(dir, "absent.sqlite")], { encoding: "utf8" });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /usage:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a database without the expected tables fails with exit 1 instead of reporting success", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-db-compact-"));
  try {
    const file = path.join(dir, "other.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE unrelated (id INTEGER)");
    db.close();
    const run = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /compaction failed:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
