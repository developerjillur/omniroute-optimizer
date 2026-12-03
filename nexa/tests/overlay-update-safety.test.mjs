import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("..", import.meta.url));
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "test@localhost",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "test@localhost",
};
function command(cwd, bin, args) {
  return spawnSync(bin, args, { cwd, encoding: "utf8", env });
}
function git(cwd, ...args) {
  const r = command(cwd, "git", args);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function write(root, rel, text) {
  const dest = path.join(root, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
}
function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "overlay-fixture-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const remote = path.join(tmp, "upstream"),
    repo = path.join(tmp, "checkout");
  fs.mkdirSync(remote);
  git(remote, "init", "-q", "-b", "main");
  for (const doc of ["README.md", "AGENTS.md", "llm.txt"])
    write(remote, doc, "1 SQL migration\n");
  write(remote, "src/lib/db/migrations/001.sql", "-- fixture\n");
  write(remote, "base.txt", "one\n");
  write(remote, "package.json", '{"version":"1.0.0"}');
  write(remote, ".gitignore", "nexa/.work/\noperator/\n");
  git(remote, "add", ".");
  git(remote, "commit", "-qm", "initial");
  git(remote, "tag", "v1.0.0");
  git(tmp, "clone", "-q", remote, repo);
  git(repo, "remote", "rename", "origin", "upstream");
  git(repo, "branch", "upstream-main");
  git(repo, "switch", "-qc", "nexalance");
  for (const f of ["apply.mjs", "restore.mjs", "update.mjs", "lib"]) {
    fs.mkdirSync(path.join(repo, "nexa"), { recursive: true });
    fs.cpSync(path.join(source, f), path.join(repo, "nexa", f), {
      recursive: true,
    });
  }
  write(repo, "nexa/new/extension/data.txt", "overlay\n");
  write(repo, "nexa/new/src/lib/db/migrations/002.sql", "-- extra\n");
  write(repo, "base.txt", "two\n");
  write(
    repo,
    "nexa/patches/base.patch",
    git(repo, "diff", "--full-index", "--", "base.txt") + "\n",
  );
  git(repo, "restore", "base.txt");
  git(repo, "add", "nexa");
  git(repo, "commit", "-qm", "overlay");
  const run = (cmd, ...args) =>
    command(repo, process.execPath, ["nexa/" + cmd + ".mjs", ...args]);
  const refs = () => [
    git(repo, "rev-parse", "upstream-main"),
    git(repo, "rev-parse", "nexalance"),
    git(repo, "branch", "--show-current"),
  ];
  function release(files, tag = "v1.1.0") {
    for (const [file, text] of files) write(remote, file, text);
    git(remote, "add", ".");
    git(remote, "add", "-f", "--", ...files.map(([file]) => file));
    git(remote, "commit", "-qm", tag);
    git(remote, "tag", tag);
    return git(remote, "rev-parse", "HEAD");
  }
  return { repo, remote, run, release, refs };
}
test("restore without a receipt leaves existing files and staged changes alone", (t) => {
  const { repo, run } = setup(t);
  write(repo, "extension/data.txt", "operator");
  write(repo, "base.txt", "local");
  git(repo, "add", "base.txt");
  assert.equal(run("restore").status, 0);
  assert.equal(
    fs.readFileSync(path.join(repo, "extension/data.txt"), "utf8"),
    "operator",
  );
  assert.equal(git(repo, "show", ":base.txt"), "local");
});
test("a new upstream file occupying a destination leaves both active refs and checkout intact", (t) => {
  const { repo, run, release, refs } = setup(t);
  const before = refs();
  release([["extension/data.txt", "upstream"]]);
  assert.notEqual(run("update").status, 0);
  assert.deepEqual(refs(), before);
  assert.equal(fs.existsSync(path.join(repo, "extension/data.txt")), false);
});
test("patch conflict on a new release leaves both refs and base files intact", (t) => {
  const { repo, run, release, refs } = setup(t);
  const before = refs();
  release([["base.txt", "conflicting change\n"]]);
  assert.notEqual(run("update").status, 0);
  assert.deepEqual(refs(), before);
  assert.equal(fs.readFileSync(path.join(repo, "base.txt"), "utf8"), "one\n");
});
test("after a clean apply the restore checks all generated content before it changes anything", (t) => {
  const { repo, run } = setup(t);
  let r = run("apply");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    fs.readFileSync(path.join(repo, "README.md"), "utf8"),
    "2 SQL migration\n",
  );
  write(repo, "extension/data.txt", "edited");
  assert.notEqual(run("restore").status, 0);
  assert.equal(
    fs.readFileSync(path.join(repo, "extension/data.txt"), "utf8"),
    "edited",
  );
  assert.equal(fs.readFileSync(path.join(repo, "base.txt"), "utf8"), "two\n");
  write(repo, "extension/data.txt", "overlay\n");
  r = run("restore");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(repo, "extension/data.txt")), false);
  assert.equal(
    fs.readFileSync(path.join(repo, "README.md"), "utf8"),
    "1 SQL migration\n",
  );
  assert.equal(git(repo, "status", "--porcelain"), "");
});
test("clean upgrade uses stable release, preserves preview tag and applies again", (t) => {
  const { repo, run, release, refs } = setup(t);
  const stable = release([["safe.txt", "release"]]);
  release([["preview.txt", "next"]], "v1.2.0-beta.1");
  let r = run("update");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(refs()[0], stable);
  assert.equal(refs()[2], "nexalance");
  assert.equal(fs.existsSync(path.join(repo, "preview.txt")), false);
  r = run("apply", "--check");
  assert.equal(r.status, 0, r.stderr);
  r = run("apply");
  assert.equal(r.status, 0, r.stderr);
  r = run("restore");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(repo, "status", "--porcelain"), "");
});
for (const conflict of [
  "ancestor-file",
  "ancestor-link",
  "destination-directory",
  "ignored-file",
]) {
  test("overlay dry-run and apply preserve " + conflict, (t) => {
    const { repo, run } = setup(t);
    git(repo, "config", "core.ignorecase", "true");
    const folder = path.join(repo, "extension");
    if (conflict === "ancestor-file") write(repo, "extension", "occupied");
    if (conflict === "ancestor-link") {
      fs.mkdirSync(path.join(repo, "shared"));
      fs.symlinkSync("shared", folder);
    }
    if (conflict === "destination-directory")
      fs.mkdirSync(path.join(folder, "data.txt"), { recursive: true });
    if (conflict === "ignored-file") {
      write(repo, "extension/data.txt", "local");
      fs.appendFileSync(path.join(repo, ".git/info/exclude"), "extension/\n");
    }
    for (const cmd of [["apply", "--check"], ["apply"]])
      assert.notEqual(run(...cmd).status, 0);
    assert.equal(fs.readFileSync(path.join(repo, "base.txt"), "utf8"), "one\n");
    if (conflict === "ancestor-file")
      assert.equal(fs.readFileSync(folder, "utf8"), "occupied");
    if (conflict === "ancestor-link")
      assert.deepEqual(fs.readdirSync(path.join(repo, "shared")), []);
    if (conflict === "ignored-file")
      assert.equal(
        fs.readFileSync(path.join(folder, "data.txt"), "utf8"),
        "local",
      );
    assert.equal(
      fs.existsSync(path.join(repo, "nexa/.work/applied.json")),
      false,
    );
  });
}
test("the exact reviewed base stays mandatory for retired patch decisions", (t) => {
  const { repo, run, release, refs } = setup(t);
  write(
    repo,
    "nexa/retired-patches.json",
    JSON.stringify({ upstreamBase: refs()[0], patches: [] }),
  );
  git(repo, "add", "nexa/retired-patches.json");
  git(repo, "commit", "-qm", "pin registry");
  const before = refs();
  release([["safe.txt", "new release"]]);
  const r = run("update");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /exact reviewed upstream base/);
  assert.deepEqual(refs(), before);
});
test("ignored local files an incoming upstream release would track are preserved", (t) => {
  const { repo, run, release, refs } = setup(t);
  const before = refs();
  write(repo, "operator/local", "operator");
  release([["operator/local", "incoming"]]);
  assert.notEqual(run("update").status, 0);
  assert.deepEqual(refs(), before);
  assert.equal(
    fs.readFileSync(path.join(repo, "operator/local"), "utf8"),
    "operator",
  );
});
test("new upstream directories, parent files and parent symlinks all block overlay collisions", (t) => {
  for (const kind of ["directory", "file", "link"]) {
    const { repo, remote, run, release, refs } = setup(t);
    const before = refs();
    if (kind === "directory") release([["extension/data.txt/entry", "new"]]);
    if (kind === "file") release([["extension", "new"]]);
    if (kind === "link") {
      fs.symlinkSync("shared", path.join(remote, "extension"));
      release([["shared/readme", "new"]]);
    }
    assert.notEqual(run("update").status, 0);
    assert.deepEqual(refs(), before);
    assert.equal(fs.existsSync(path.join(repo, "extension")), false);
  }
});
test("a restore preserves a staged-only edit and a partial restore is retryable", (t) => {
  const { repo, run } = setup(t);
  assert.equal(run("apply").status, 0);
  write(repo, "base.txt", "staged");
  git(repo, "add", "base.txt");
  write(repo, "base.txt", "two\n");
  assert.notEqual(run("restore").status, 0);
  assert.equal(git(repo, "show", ":base.txt"), "staged");
  git(repo, "add", "base.txt");
  const file = path.join(repo, "nexa/.work/applied.json"),
    receipt = JSON.parse(fs.readFileSync(file));
  write(
    repo,
    "nexa/.work/applied.json",
    JSON.stringify({ ...receipt, phase: "restoring" }),
  );
  fs.unlinkSync(path.join(repo, "extension/data.txt"));
  assert.equal(run("restore").status, 0);
  assert.equal(git(repo, "status", "--porcelain"), "");
});
test("legacy apply receipts restore verified content", (t) => {
  const { repo, run } = setup(t);
  assert.equal(run("apply").status, 0);
  const receipt = JSON.parse(
    fs.readFileSync(path.join(repo, "nexa/.work/applied.json")),
  );
  write(
    repo,
    "nexa/.work/applied.json",
    JSON.stringify({ patched: receipt.patched, created: receipt.created }),
  );
  assert.equal(run("restore").status, 0);
  assert.equal(git(repo, "status", "--porcelain"), "");
});
test("update catches case-alias collisions on case-insensitive checkouts", (t) => {
  const { repo, run, release, refs } = setup(t);
  git(repo, "config", "core.ignorecase", "true");
  const before = refs();
  release([["Extension/DATA.txt", "new upstream"]]);
  assert.notEqual(run("update").status, 0);
  assert.deepEqual(refs(), before);
});
test("dry-run checks dependent patches in their actual apply order", (t) => {
  const { repo, run } = setup(t);
  write(
    repo,
    "nexa/patches/zz-second.patch",
    "diff --git a/base.txt b/base.txt\n--- a/base.txt\n+++ b/base.txt\n@@ -1 +1 @@\n-two\n+three\n",
  );
  const r = run("apply", "--check");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(run("apply").status, 0);
  assert.equal(fs.readFileSync(path.join(repo, "base.txt"), "utf8"), "three\n");
  assert.equal(run("restore").status, 0);
});
test("dry-run identifies each conflicting patch without touching the active worktree", (t) => {
  const { repo, run } = setup(t);
  for (const label of ["a", "b"])
    write(
      repo,
      "nexa/patches/bad-" + label + ".patch",
      "diff --git a/base.txt b/base.txt\n--- a/base.txt\n+++ b/base.txt\n@@ -1 +1 @@\n-absent\n+replacement\n",
    );
  const r = run("apply", "--check");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /bad-a\.patch/);
  assert.match(r.stderr, /bad-b\.patch/);
  assert.equal(fs.readFileSync(path.join(repo, "base.txt"), "utf8"), "one\n");
});

test("when a ref is locked the old working tree, active branches and tags are preserved", (t) => {
  const { repo, run, release, refs } = setup(t);
  const before = refs();
  release([["release-only", "new file"]]);
  write(repo, ".git/refs/heads/upstream-main.lock", "fixture owns the lock");
  const r = run("update");
  assert.notEqual(r.status, 0);
  assert.deepEqual(refs(), before);
  assert.equal(git(repo, "status", "--porcelain"), "");
  assert.equal(git(repo, "tag", "-l", "v1.1.0"), "");
  assert.equal(fs.existsSync(path.join(repo, "release-only")), false);
});
test("opting in to upstream main selects its tip, including after a stable release", (t) => {
  const { repo, run, release, refs } = setup(t);
  release([["release-only", "stable"]]);
  const next = release([["preview", "development"]], "v1.2.0-beta.1");
  const r = run("update", "--main");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(refs()[0], next);
  assert.equal(
    fs.readFileSync(path.join(repo, "preview"), "utf8"),
    "development",
  );
});
test("an upstream directory matching the reserved overlay name is refused", (t) => {
  const { repo, run, release, refs } = setup(t);
  const before = refs();
  release([["Nexa/foreign", "incoming"]]);
  const r = run("update");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /reserved nexa/i);
  assert.deepEqual(refs(), before);
});

test("dry-run catches ignored data occupying a patch-created file", (t) => {
  const { repo, run } = setup(t);
  write(
    repo,
    "nexa/patches/create.patch",
    "diff --git a/operator/local b/operator/local\nnew file mode 100644\n--- /dev/null\n+++ b/operator/local\n@@ -0,0 +1 @@\n+generated\n",
  );
  write(repo, "operator/local", "private value");
  const r = run("apply", "--check");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Patch destination already exists locally/);
  assert.equal(
    fs.readFileSync(path.join(repo, "operator/local"), "utf8"),
    "private value",
  );
});
