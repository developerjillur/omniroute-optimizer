// nexa/lib/overlay.mjs — core engine for the NexaLance OmniRoute child-theme overlay.
//
// The nexalance integration branch keeps upstream source pristine and stores
// customizations in nexa/. Prepare patches and additions against the pinned
// upstream tree before applying them or advancing the paired release refs.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  checkPath,
  materialize,
  prepareOverlay,
  runGit,
} from "./overlayPlan.mjs";
import path from "node:path";
import { verifyRetiredPatches } from "./retiredPatches.mjs";

export const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
export const BASE_REF = "upstream-main";
export const NEXA = path.join(REPO, "nexa");
export const PATCH_DIR = path.join(NEXA, "patches");
export const NEW_DIR = path.join(NEXA, "new");
export const WORK_DIR = path.join(NEXA, ".work");
export const APPLIED_MARKER = path.join(WORK_DIR, "applied.json");

export function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    }).trim();
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(" ")} failed:\n${e.stderr || e.message}`);
  }
}

// ---- inventory -------------------------------------------------------------

export function listPatches(base = BASE_REF) {
  if (!fs.existsSync(PATCH_DIR)) return [];
  const names = fs
    .readdirSync(PATCH_DIR)
    .filter((f) => f.endsWith(".patch"))
    .sort();
  const registryPath = path.join(NEXA, "retired-patches.json");
  const retired = fs.existsSync(registryPath)
    ? verifyRetiredPatches(
        JSON.parse(fs.readFileSync(registryPath, "utf8")),
        git(["rev-parse", base]),
        names,
        (name) => fs.readFileSync(path.join(PATCH_DIR, name)),
        (target) => git(["rev-parse", `${base}:${target}`]),
      )
    : new Set();
  return names
    .filter((name) => !retired.has(name))
    .map((name) => path.join(PATCH_DIR, name));
}

// The reliable target path of a patch = its `+++ b/<path>` line (slug reversal is unsafe
// for paths containing `__`, e.g. `__tests__`).
export function patchTarget(patchPath) {
  const txt = fs.readFileSync(patchPath, "utf8");
  const m = txt.match(/^\+\+\+ b\/(.+)$/m);
  return m ? m[1].trim() : null;
}

export function listNewFiles() {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    if (fs.lstatSync(dir).isSymbolicLink())
      throw new Error("Invalid overlay source directory: " + dir);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else out.push({ src: abs, dest: path.relative(NEW_DIR, abs) });
    }
  };
  walk(NEW_DIR);
  return out.sort((a, b) => a.dest.localeCompare(b.dest));
}

// ---- pristine guard --------------------------------------------------------

// Everything OUTSIDE nexa/ must equal upstream-main, with no untracked strays.
export function checkPristine() {
  if (
    !git(["rev-parse", "--verify", "--quiet", BASE_REF + "^{commit}"], {
      allowFail: true,
    })
  )
    return {
      pristine: false,
      offenders: [
        "The pinned upstream-main commit is missing in this checkout. Apply the source overlay in a matching upstream integration checkout.",
      ],
    };
  const changed = (
    git(["diff", "--name-only", BASE_REF, "--", ".", ":(exclude)nexa/"]) || ""
  )
    .split("\n")
    .filter(Boolean);
  const untracked = (git(["ls-files", "--others", "--exclude-standard"]) || "")
    .split("\n")
    .filter(Boolean)
    .filter((f) => !f.startsWith("nexa/"));
  const staged = git([
    "diff",
    "--cached",
    "--name-only",
    BASE_REF,
    "--",
    ".",
    ":(exclude)nexa/",
  ])
    .split("\n")
    .filter(Boolean);
  const offenders = [
    ...new Set([
      ...changed,
      ...staged,
      ...untracked.map((f) => f + " (untracked)"),
    ]),
  ];
  return { pristine: offenders.length === 0, offenders };
}

export function assertPristine() {
  const r = checkPristine();
  if (!r.pristine) {
    throw new Error(
      "Base is NOT pristine (something outside nexa/ differs from upstream-main).\n" +
        "If the tree is in an APPLIED state, run `node nexa/restore.mjs` first.\n" +
        "Offenders:\n  " +
        r.offenders.join("\n  "),
    );
  }
}

// ---- patch health ----------------------------------------------------------

function plan(baseRef = BASE_REF, inspectLocal = true) {
  const base = git(["rev-parse", baseRef + "^{commit}"]);
  return prepareOverlay({
    repo: REPO,
    base,
    patches: listPatches(base),
    added: listNewFiles(),
    syncDocs: syncMigrationDocCounts,
    inspectLocal,
    patchTarget,
  });
}

export function checkPatches(baseRef = BASE_REF) {
  const newFiles = listNewFiles().length;
  let total = 0;
  try {
    if (
      !git(["rev-parse", "--verify", "--quiet", baseRef + "^{commit}"], {
        allowFail: true,
      })
    )
      throw new Error(
        "The pinned upstream commit is missing. Verify the source overlay in a matching upstream integration checkout.",
      );
    total = listPatches(baseRef).length;
    plan(baseRef, !isApplied());
    return { total, newFiles, failed: [] };
  } catch (error) {
    return {
      total,
      newFiles,
      failed: error.problems ?? [
        { patch: "overlay", target: baseRef, reason: error.message },
      ],
    };
  }
}

// ---- apply / restore -------------------------------------------------------

function syncTranslatedMigrationRow(content, count, relative) {
  const rows = [...content.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].filter(
    ([row]) => row.includes("better-sqlite3"),
  );
  if (rows.length !== 1) throw Error(`Expected one database row: ${relative}`);
  const [row] = rows[0];
  const tail = row.match(/—([\s\S]*?)<\/td>/);
  if (!tail) throw Error(`Expected database counts after em dash: ${relative}`);
  const numbers = [...tail[1].matchAll(/<[^>]*>|[0-9٠-٩۰-۹]+/g)].filter(
    ([token]) => !token.startsWith("<"),
  );
  if (numbers.length !== 2)
    throw Error(`Expected module and migration counts: ${relative}`);
  const number = numbers[1];
  const first = number[0].charCodeAt(0);
  const zero =
    first >= 0x660 && first <= 0x669
      ? 0x660
      : first >= 0x6f0 && first <= 0x6f9
        ? 0x6f0
        : 0x30;
  const translated = String(count).replace(/\d/g, (digit) =>
    String.fromCharCode(zero + Number(digit)),
  );
  const position = tail.index + 1 + number.index;
  const updated =
    row.slice(0, position) +
    translated +
    row.slice(position + number[0].length);
  return (
    content.slice(0, rows[0].index) +
    updated +
    content.slice(rows[0].index + row.length)
  );
}

// Derived documentation counts describe the applied package, while the saved base stays pristine.
export function syncMigrationDocCounts(root = REPO, migrationCount) {
  const count =
    migrationCount ??
    fs
      .readdirSync(path.join(root, "src/lib/db/migrations"))
      .filter((name) => name.endsWith(".sql")).length;
  const changed = [];
  const snapshot = "docs/reference/derived-facts.json";
  if (checkPath(root, snapshot)) {
    const file = path.join(root, snapshot);
    const before = fs.readFileSync(file, "utf8");
    const facts = JSON.parse(before);
    if (!Number.isSafeInteger(facts.migrations))
      throw Error(`Missing migration count in ${snapshot}`);
    if (facts.migrations !== count) {
      const after = before.replace(/("migrations"\s*:\s*)\d+/, (_, prefix) => prefix + count);
      if (JSON.parse(after).migrations !== count)
        throw Error(`Could not update migration count in ${snapshot}`);
      fs.writeFileSync(file, after);
      changed.push(snapshot);
    }
  }
  const documents = ["README.md", "AGENTS.md", "llm.txt"];
  const locales = path.join(root, "docs/i18n");
  if (fs.existsSync(locales)) {
    if (fs.lstatSync(locales).isSymbolicLink()) {
      throw Error("Unsafe documentation path: docs/i18n");
    }
    for (const entry of fs.readdirSync(locales, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const filename of ["llm.txt", "README.md"]) {
        const rel = `docs/i18n/${entry.name}/${filename}`;
        try {
          fs.lstatSync(path.join(root, rel));
          documents.push(rel);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    }
  }
  for (const rel of documents) {
    const file = path.join(root, rel);
    if (fs.lstatSync(file).isSymbolicLink())
      throw Error(`Unsafe documentation path: ${rel}`);
    const before = fs.readFileSync(file, "utf8");
    const after =
      rel.startsWith("docs/i18n/") && rel.endsWith("/README.md")
        ? syncTranslatedMigrationRow(before, count, rel)
        : before.replace(
            /\d+\+? ((?:versioned )?(?:SQL )?migrations?\b)/gi,
            `${count} $1`,
          );
    if (before !== after) {
      fs.writeFileSync(file, after);
      changed.push(rel);
    }
  }
  return changed;
}

export function withOverlayLock(operation) {
  checkPath(REPO, "nexa/.work");
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const lock = path.join(WORK_DIR, "operation.lock");
  try {
    fs.writeFileSync(lock, String(process.pid) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    throw new Error(
      "Another overlay operation owns " +
        lock +
        ". If interrupted, confirm the recorded process has exited before removing its lock.",
    );
  }
  try {
    return operation();
  } finally {
    fs.unlinkSync(lock);
  }
}

function writeReceipt(value) {
  const temp = path.join(WORK_DIR, "receipt-" + randomUUID());
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    fs.renameSync(temp, APPLIED_MARKER);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function applyOverlay({ quiet = false } = {}) {
  return withOverlayLock(() => {
    if (isApplied())
      throw new Error("Overlay already has an apply receipt. Restore first.");
    assertPristine();
    const prepared = plan();
    materialize(REPO, prepared, "apply", { validateOnly: true });
    const patched = prepared.files.filter((f) => f.before).map((f) => f.dest);
    const created = prepared.files.filter((f) => !f.before).map((f) => f.dest);
    writeReceipt({ ...prepared, phase: "applying", patched, created });
    try {
      materialize(REPO, prepared, "apply");
      writeReceipt({ ...prepared, phase: "applied", patched, created });
    } catch (e) {
      try {
        materialize(REPO, prepared, "restore", { partial: true });
        fs.unlinkSync(APPLIED_MARKER);
      } catch (rollback) {
        throw new Error(
          e.message + "; partial apply receipt retained: " + rollback.message,
          { cause: e },
        );
      }
      throw e;
    }
    if (!quiet)
      console.log(
        "  Applied " +
          patched.length +
          " tracked changes and " +
          created.length +
          " additions. Run node nexa/restore.mjs after use.",
      );
    return { patched, created };
  });
}

export function restore({ quiet = false } = {}) {
  return withOverlayLock(() => {
    if (!isApplied()) {
      if (!quiet) console.log("  No applied overlay receipt.");
      return;
    }
    if (!checkPath(REPO, "nexa/.work/applied.json")?.isFile())
      throw new Error("Invalid apply receipt");
    const receipt = JSON.parse(fs.readFileSync(APPLIED_MARKER, "utf8"));
    let prepared = receipt;
    if (!receipt.version) {
      prepared = plan(BASE_REF, false);
      const recorded = new Set([...receipt.patched, ...receipt.created]);
      if (
        recorded.size !== prepared.files.length ||
        prepared.files.some((f) => !recorded.has(f.dest))
      )
        throw new Error(
          "Legacy receipt does not match the pinned overlay; files were preserved.",
        );
    } else if (receipt.version !== 2 || !Array.isArray(receipt.files))
      throw new Error("Unsupported overlay receipt");
    if (prepared.base !== git(["rev-parse", BASE_REF]))
      throw new Error("Recorded upstream base changed; files were preserved.");
    const baseEntries = new Map(
      runGit(REPO, ["ls-tree", "-r", "-z", prepared.base])
        .toString()
        .split("\0")
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf("\t"),
            [mode, , hash] = line.slice(0, tab).split(" ");
          return [line.slice(tab + 1), mode + " " + hash];
        }),
    );
    for (const f of prepared.files)
      if (f.before !== (baseEntries.get(f.dest) ?? null))
        throw new Error(
          "Apply receipt disagrees with original upstream file: " + f.dest,
        );
    const partial =
      receipt.phase === "applying" || receipt.phase === "restoring";
    materialize(REPO, prepared, "restore", { partial, validateOnly: true });
    writeReceipt({ ...prepared, phase: "restoring" });
    materialize(REPO, prepared, "restore", { partial });
    fs.unlinkSync(APPLIED_MARKER);
    if (!quiet) console.log("  Restored the recorded overlay files.");
  });
}

export function isApplied() {
  return !!fs.lstatSync(APPLIED_MARKER, { throwIfNoEntry: false });
}

// ---- base version ----------------------------------------------------------

export function baseVersion() {
  // Abbreviation length depends on the checkout's object count and core.abbrev.
  // A full object ID keeps generated manifests identical in shallow CI clones.
  const sha = git(["rev-parse", BASE_REF]);
  let version = "?";
  try {
    version =
      JSON.parse(git(["show", `${BASE_REF}:package.json`])).version || "?";
  } catch {}
  return { sha, version };
}

// ---- release tracking ------------------------------------------------------
// A production earning gateway tracks upstream RELEASE TAGS, not bleeding-edge `main`.
// Newest release tag (semver `vX.Y.Z`), using git's own version sort.
export function latestReleaseTag() {
  const out =
    git(["tag", "-l", "v*", "--sort=-v:refname"], { allowFail: true }) || "";
  const tags = out
    .split("\n")
    .map((s) => s.trim())
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t));
  return tags[0] || null;
}

// Are we already on the newest release? (base commit == the tag's commit)
export function releaseStatus() {
  const tag = latestReleaseTag();
  if (!tag) return { tag: null, onLatest: null, baseSha: null, tagSha: null };
  const baseSha = git(["rev-parse", BASE_REF], { allowFail: true });
  const tagSha = git(["rev-parse", `${tag}^{commit}`], { allowFail: true });
  return { tag, baseSha, tagSha, onLatest: !!baseSha && baseSha === tagSha };
}
