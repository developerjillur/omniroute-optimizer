import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

export function runGit(repo, args, options = {}) {
  return execFileSync("git", args, {
    cwd: repo,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 128 << 20,
    ...options,
  });
}

export function checkPath(root, relative) {
  const parts = relative.split("/");
  if (
    !relative ||
    path.isAbsolute(relative) ||
    parts.some(
      (x) => !x || x === "." || x === ".." || x.toLowerCase() === ".git",
    )
  )
    throw new Error("Invalid overlay path: " + relative);
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || (i < parts.length - 1 && !stat.isDirectory()))
      throw new Error(
        "Overlay path has an incompatible component: " + relative,
      );
    if (i === parts.length - 1) return stat;
  }
}

function indexEntries(repo, env) {
  const result = new Map();
  for (const row of runGit(repo, ["ls-files", "--stage", "-z"], { env })
    .toString()
    .split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    const [mode, hash, stage] = row.slice(0, tab).split(" ");
    if (stage !== "0") throw new Error("Unresolved Git index entries");
    result.set(row.slice(tab + 1), mode + " " + hash);
  }
  return result;
}

function setIndex(repo, entries, env) {
  if (!entries.length) return;
  const zero = "0 " + "0".repeat(40);
  const input = entries
    .map(([dest, entry]) => (entry || zero) + "\t" + dest + "\0")
    .join("");
  runGit(repo, ["update-index", "-z", "--index-info"], { env, input });
}

function objectHash(repo, files) {
  if (!files.length) return [];
  return runGit(repo, ["hash-object", "-w", "--no-filters", "--", ...files])
    .toString()
    .trim()
    .split("\n");
}

function reserveFiles(root, initial, incoming, inspectLocal) {
  const ignoreCase =
    runGit(root, [
      "config",
      "--type=bool",
      "--default=false",
      "--get",
      "core.ignorecase",
    ])
      .toString()
      .trim() === "true";
  const key = (value) =>
    ignoreCase ? value.normalize("NFC").toLowerCase() : value;
  const paths = new Set([...initial.keys()].map(key));
  const directories = new Set();
  for (const file of paths) {
    for (let i = file.indexOf("/"); i !== -1; i = file.indexOf("/", i + 1))
      directories.add(file.slice(0, i));
  }
  for (const { src, dest } of incoming) {
    if (
      dest.split("/")[0].toLowerCase() === "nexa" ||
      !fs.lstatSync(src).isFile()
    )
      throw new Error("Invalid overlay source or destination: " + dest);
    if (paths.has(key(dest)) || directories.has(key(dest)))
      throw new Error(
        "Overlay destination already exists in upstream: " + dest,
      );
    for (let i = dest.indexOf("/"); i !== -1; i = dest.indexOf("/", i + 1))
      if (paths.has(key(dest.slice(0, i))))
        throw new Error("Upstream file occupies parent of " + dest);
    if (inspectLocal && checkPath(root, dest))
      throw new Error("Overlay destination already exists locally: " + dest);
    paths.add(key(dest));
    for (let i = dest.indexOf("/"); i !== -1; i = dest.indexOf("/", i + 1))
      directories.add(key(dest.slice(0, i)));
  }
}

export function prepareOverlay({
  repo,
  base,
  patches,
  added,
  syncDocs,
  inspectLocal,
  patchTarget,
}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-overlay-plan-"));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
  try {
    runGit(repo, ["read-tree", base], { env });
    const original = indexEntries(repo, env);
    reserveFiles(repo, original, added, inspectLocal);
    const problems = [];
    for (const patch of patches) {
      const saved = path.join(scratch, "prior-index");
      // Git replaces its index under a lock. A link preserves the precise pre-patch
      // state so one rejected patch cannot contaminate the next diagnostic.
      try {
        fs.linkSync(env.GIT_INDEX_FILE, saved);
      } catch {
        fs.copyFileSync(env.GIT_INDEX_FILE, saved, fs.constants.COPYFILE_EXCL);
      }
      try {
        runGit(
          repo,
          ["apply", "--cached", "--3way", "--whitespace=nowarn", patch],
          { env },
        );
      } catch (error) {
        problems.push({
          patch: path.basename(patch),
          target: patchTarget(patch),
          reason: error.stderr?.toString().trim() || error.message,
        });
        fs.renameSync(saved, env.GIT_INDEX_FILE);
      } finally {
        if (fs.existsSync(saved)) fs.unlinkSync(saved);
      }
    }
    if (problems.length)
      throw Object.assign(
        new Error(problems.map((p) => p.patch + ": " + p.reason).join("\n")),
        { problems },
      );
    const patched = indexEntries(repo, env);
    reserveFiles(repo, patched, added, false);
    const hashes = objectHash(
      repo,
      added.map((f) => f.src),
    );
    const newEntries = added.map(({ src, dest }, i) => [
      dest,
      (fs.statSync(src).mode & 0o111 ? "100755 " : "100644 ") + hashes[i],
    ]);
    setIndex(repo, newEntries, env);
    const final = new Map([...patched, ...newEntries]);
    const documents = [...final.keys()].filter((f) =>
      f === "docs/reference/derived-facts.json" ||
      /^(?:README\.md|AGENTS\.md|llm\.txt|docs\/i18n\/[^/]+\/(?:README\.md|llm\.txt))$/.test(f),
    );
    const root = path.join(scratch, "docs-root");
    fs.mkdirSync(root);
    if (documents.length)
      runGit(
        repo,
        ["checkout-index", "-z", "--stdin", "--prefix=" + root + "/"],
        { env, input: documents.join("\0") + "\0" },
      );
    const count = [...final.keys()].filter((f) =>
      /^src\/lib\/db\/migrations\/[^/]+\.sql$/.test(f),
    ).length;
    const changedDocs = syncDocs(root, count);
    const docHashes = objectHash(
      repo,
      changedDocs.map((f) => path.join(root, f)),
    );
    changedDocs.forEach((f, i) =>
      final.set(f, final.get(f).slice(0, 7) + docHashes[i]),
    );
    const files = [];
    for (const dest of new Set([
      ...original.keys(),
      ...final.keys(),
      ...patched.keys(),
    ])) {
      const before = original.get(dest) ?? null,
        index = patched.get(dest) ?? null,
        after = final.get(dest) ?? null;
      if (before === index && before === after) continue;
      if (inspectLocal && !before && index && checkPath(repo, dest))
        throw new Error("Patch destination already exists locally: " + dest);
      if (
        dest.split("/")[0].toLowerCase() === "nexa" ||
        [before, index, after].some(
          (e) => e && !/^100(644|755) [a-f0-9]{40}$/.test(e),
        )
      )
        throw new Error("Unsupported overlay target: " + dest);
      files.push({ dest, before, index, after });
    }
    return { version: 2, base, files };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function workEntry(root, dest) {
  const st = checkPath(root, dest);
  if (!st) return null;
  if (!st.isFile())
    throw new Error("Overlay path is not a regular file: " + dest);
  const data = fs.readFileSync(path.join(root, dest));
  const hash = createHash("sha1")
    .update("blob " + data.length + "\0")
    .update(data)
    .digest("hex");
  return (st.mode & 0o111 ? "100755 " : "100644 ") + hash;
}

export function materialize(
  repo,
  plan,
  direction,
  { partial = false, validateOnly = false } = {},
) {
  const restore = direction === "restore";
  const entries = indexEntries(repo, process.env);
  const writes = [];
  const updates = [];
  for (const { dest, before, index, after } of plan.files) {
    if (
      dest.split("/")[0].toLowerCase() === "nexa" ||
      [before, index, after].some(
        (e) => e !== null && !/^100(644|755) [a-f0-9]{40}$/.test(e),
      )
    )
      throw new Error("Invalid overlay receipt for " + dest);
    const current = workEntry(repo, dest),
      staged = entries.get(dest) ?? null;
    const workExpected = restore ? after : before,
      indexExpected = restore ? index : before;
    const goal = restore ? before : after,
      indexGoal = restore ? before : index;
    if (current !== workExpected && !(partial && current === goal))
      throw new Error(
        "Local working file differs from the overlay receipt: " + dest,
      );
    if (staged !== indexExpected && !(partial && staged === indexGoal))
      throw new Error(
        "Local staged file differs from the overlay receipt: " + dest,
      );
    if (current !== goal) writes.push({ dest, current, goal });
    if (staged !== indexGoal) updates.push([dest, indexGoal]);
  }
  if (validateOnly) return;
  for (const { dest, current, goal } of writes) {
    if (workEntry(repo, dest) !== current)
      throw new Error("Local file changed during overlay operation: " + dest);
    const target = path.join(repo, dest);
    if (goal === null) {
      fs.unlinkSync(target);
      continue;
    }
    const [mode, oid] = goal.split(" ");
    const bytes = runGit(repo, ["cat-file", "blob", oid]);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = path.join(path.dirname(target), ".nexa-" + randomUUID());
    try {
      fs.writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
      const permissions = current
        ? fs.statSync(target).mode & 0o777
        : 0o666 & ~process.umask();
      const executable = mode === "100755";
      const resultMode =
        executable && !(permissions & 0o111)
          ? permissions | ((permissions & 0o444) >> 2)
          : executable
            ? permissions
            : permissions & ~0o111;
      fs.chmodSync(tmp, resultMode);
      if (current === null)
        fs.copyFileSync(tmp, target, fs.constants.COPYFILE_EXCL);
      else fs.renameSync(tmp, target);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
  setIndex(repo, updates, process.env);
}
