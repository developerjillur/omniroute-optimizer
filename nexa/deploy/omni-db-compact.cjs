// Offline trim and compaction of the OmniRoute database. Run only while the service is stopped:
// omni-db-compact.sh does that, keeps a copy and restores it on failure.
//
//   node omni-db-compact.cjs <storage.sqlite> [<omniroute package dir>]
//
// With the package dir the database is opened with the package's own better-sqlite3 (the same SQLite build the
// service uses). Without it Node's built-in node:sqlite is used. Only the calls both drivers share are used here.
//
// Why: SQLite runs on the router's single main thread. On 2026-12-06 the file had grown to 4.2 GB with a 16 MiB
// page cache (2.47 million conversation_turn_nodes rows, 1.58 million quota_snapshots rows) and a main-thread
// sample under load showed 15.7 percent of the time in pread and as much again in B-tree work.
//
// What it does, in this order:
//   1. writes the retention and cache settings the way the dashboard stores them (key_value, namespace
//      databaseSettings, JSON values, both the dotted and the flat key), so the service keeps the file small;
//   2. deletes the rows the new retention would delete anyway, with the WHERE clauses of src/lib/db/cleanup.ts;
//   3. VACUUM, ANALYZE, integrity_check and foreign_key_check. A failed check exits 1.
"use strict";

const fs = require("node:fs");

const RETENTION_DAYS = { conversationTurnNodes: 7, quotaSnapshots: 14, usageHistory: 90 };
// KiB of page cache, and bytes of the file mapped instead of read with pread (SQLite caps it at its build limit).
const CACHE_SIZE_KIB = 262144;
const MMAP_BYTES = 2147418112;

function settingsToWrite() {
  const out = {};
  for (const [key, days] of Object.entries(RETENTION_DAYS)) {
    out[`retention.${key}`] = days;
    out[key] = days;
  }
  out["optimization.cacheSize"] = CACHE_SIZE_KIB;
  out.cacheSize = CACHE_SIZE_KIB;
  out.mmapSize = MMAP_BYTES;
  return out;
}

function openDatabase(dbPath, pkgDir) {
  if (pkgDir) {
    const Database = require(require.resolve("better-sqlite3", { paths: [pkgDir] }));
    return { db: new Database(dbPath, { timeout: 30000 }), driver: "better-sqlite3" };
  }
  const { DatabaseSync } = require("node:sqlite");
  return { db: new DatabaseSync(dbPath), driver: "node:sqlite" };
}

function compact(dbPath, pkgDir, now = Date.now(), log = () => {}) {
  const { db, driver } = openDatabase(dbPath, pkgDir);
  const sizeMiB = () => Math.round(fs.statSync(dbPath).size / 1048576);
  const one = (sql, ...args) => Object.values(db.prepare(sql).get(...args) || {})[0];
  const count = (table) => one(`SELECT COUNT(*) FROM ${table}`);
  const cutoff = (days) => new Date(now - days * 86400000).toISOString();
  const result = { driver, sizeBeforeMiB: sizeMiB(), deleted: {} };
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA cache_size = -1048576"); // 1 GiB for this one job
    db.exec("PRAGMA temp_store = MEMORY");
    log("opened", dbPath, `${result.sizeBeforeMiB} MiB`, driver);

    const settings = settingsToWrite();
    const upsert = db.prepare(
      "INSERT INTO key_value (namespace, key, value) VALUES ('databaseSettings', ?, ?) " +
        "ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value"
    );
    db.exec("BEGIN");
    for (const [key, value] of Object.entries(settings)) upsert.run(key, JSON.stringify(value));
    db.exec("COMMIT");
    result.settings = settings;
    log("settings written");

    result.rowsBefore = {
      conversation_turn_nodes: count("conversation_turn_nodes"),
      agentic_conversations: count("agentic_conversations"),
      quota_snapshots: count("quota_snapshots"),
    };
    const turnCutoff = cutoff(RETENTION_DAYS.conversationTurnNodes);
    result.deleted.conversation_turn_nodes = Number(
      db.prepare("DELETE FROM conversation_turn_nodes WHERE last_seen_at < ?").run(turnCutoff).changes
    );
    log("conversation_turn_nodes deleted", result.deleted.conversation_turn_nodes);
    result.deleted.agentic_conversations = Number(
      db
        .prepare(
          `DELETE FROM agentic_conversations
           WHERE last_seen_at < ?
             AND NOT EXISTS (
               SELECT 1 FROM conversation_turn_nodes n WHERE n.conversation_id = agentic_conversations.id
             )`
        )
        .run(turnCutoff).changes
    );
    log("orphaned agentic_conversations deleted", result.deleted.agentic_conversations);
    result.deleted.quota_snapshots = Number(
      db
        .prepare("DELETE FROM quota_snapshots WHERE created_at < ?")
        .run(cutoff(RETENTION_DAYS.quotaSnapshots)).changes
    );
    log("quota_snapshots deleted", result.deleted.quota_snapshots);

    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec("VACUUM");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec("ANALYZE");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    result.integrity = String(one("PRAGMA integrity_check"));
    result.foreignKeyViolations = db.prepare("PRAGMA foreign_key_check").all().length;
    result.rowsAfter = {
      conversation_turn_nodes: count("conversation_turn_nodes"),
      agentic_conversations: count("agentic_conversations"),
      quota_snapshots: count("quota_snapshots"),
    };
  } finally {
    db.close();
  }
  result.sizeAfterMiB = sizeMiB();
  result.ok = result.integrity === "ok" && result.foreignKeyViolations === 0;
  return result;
}

module.exports = { compact, settingsToWrite, RETENTION_DAYS, CACHE_SIZE_KIB, MMAP_BYTES };

if (require.main === module) {
  const [, , dbPath, pkgDir] = process.argv;
  if (!dbPath || !fs.existsSync(dbPath)) {
    console.error("usage: node omni-db-compact.cjs <storage.sqlite> [<omniroute package dir>]");
    process.exit(2);
  }
  const started = Date.now();
  const log = (...args) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s]`, ...args);
  let result;
  try {
    result = compact(dbPath, pkgDir, Date.now(), log);
  } catch (error) {
    console.error("compaction failed:", error && error.message ? error.message : error);
    process.exit(1);
  }
  log("rows before", JSON.stringify(result.rowsBefore));
  log("rows after ", JSON.stringify(result.rowsAfter));
  log(`integrity_check: ${result.integrity} | foreign_key_check rows: ${result.foreignKeyViolations}`);
  log(`${result.ok ? "OK" : "CHECK FAILED"} ${result.sizeBeforeMiB} MiB -> ${result.sizeAfterMiB} MiB`);
  process.exit(result.ok ? 0 : 1);
}
