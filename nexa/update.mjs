#!/usr/bin/env node
// Resolve the upstream object before moving the paired local base and overlay refs.
import {
  REPO,
  BASE_REF,
  git,
  assertPristine,
  checkPatches,
  withOverlayLock,
  isApplied,
} from "./lib/overlay.mjs";
import { checkPath, runGit } from "./lib/overlayPlan.mjs";

function contains(older, newer) {
  return (
    git(["merge-base", "--is-ancestor", older, newer], { allowFail: true }) !==
    null
  );
}

function update() {
  if (isApplied()) throw Error("Restore the applied overlay before updating.");
  assertPristine();
  if (git(["status", "--porcelain", "--untracked-files=no"]))
    throw Error(
      "Uncommitted or staged changes must be preserved before updating.",
    );
  const branch = git(["branch", "--show-current"]);
  if (![BASE_REF, "nexalance"].includes(branch))
    throw Error(
      "Run the updater in the upstream-main or nexalance integration checkout.",
    );
  const other = branch === BASE_REF ? "nexalance" : BASE_REF;
  if (
    git(["worktree", "list", "--porcelain"])
      .split("\n")
      .includes("branch refs/heads/" + other)
  )
    throw Error(
      "Another worktree is using " + other + ". Its files were preserved.",
    );

  const main = process.argv.includes("--main");
  const rows = git([
    "ls-remote",
    "--refs",
    "--sort=-v:refname",
    main ? "--heads" : "--tags",
    "upstream",
    main ? "refs/heads/main" : "refs/tags/v*",
  ]).split("\n");
  const entry = rows
    .map((row) => row.split("\t"))
    .find(([, ref]) =>
      main
        ? ref === "refs/heads/main"
        : /^refs\/tags\/v\d+\.\d+\.\d+$/.test(ref),
    );
  if (!entry)
    throw Error(
      "No matching upstream " +
        (main ? "main branch" : "stable release") +
        " found.",
    );
  const [object, ref] = entry;
  // An unnamed fetch with an empty refmap downloads the object without advancing
  // local tags, the upstream/main tracking ref, or the working branch.
  runGit(REPO, [
    "fetch",
    "--no-tags",
    "--no-write-fetch-head",
    "--refmap=",
    "upstream",
    ref,
  ]);
  const target = git(["rev-parse", "--verify", object + "^{commit}"]);
  const base = git(["rev-parse", BASE_REF]),
    head = git(["rev-parse", "nexalance"]);
  if (!contains(base, target))
    throw Error("The upstream target is not a fast-forward from " + BASE_REF);
  if (!contains(base, head))
    throw Error("The overlay branch does not descend from its base");
  const oldTag = main
    ? null
    : git(["rev-parse", "--verify", "--quiet", ref], { allowFail: true });
  if (oldTag && oldTag !== object)
    throw Error("Upstream tag differs from the existing local tag: " + ref);
  if (target === base) {
    console.log("  Already at " + ref + " (" + base + ").");
    return;
  }
  if (
    runGit(REPO, ["ls-tree", "-z", "--name-only", target])
      .toString()
      .split("\0")
      .some((name) => name.toLowerCase() === "nexa")
  )
    throw Error("Upstream occupies the reserved nexa overlay directory.");
  const health = checkPatches(target);
  if (health.failed.length)
    throw Error(
      "Incompatible overlay for " +
        ref +
        ": " +
        health.failed.map((x) => x.reason).join("\n"),
    );

  const mergedTree = git(["merge-tree", "--write-tree", head, target]);
  const nextHead = contains(target, head)
    ? head
    : head === base
      ? target
      : git([
          "commit-tree",
          mergedTree,
          "-p",
          head,
          "-p",
          target,
          "-m",
          "Merge upstream " + ref.replace(/^refs\/(tags|heads)\//, ""),
        ]);
  const current = branch === BASE_REF ? base : head,
    next = branch === BASE_REF ? target : nextHead;
  for (const file of runGit(REPO, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=A",
    "-z",
    current,
    next,
  ])
    .toString()
    .split("\0")
    .filter(Boolean)) {
    if (checkPath(REPO, file))
      throw Error("Existing local path would be replaced: " + file);
  }
  const updates = [
    "start",
    `update refs/heads/nexalance ${nextHead} ${head}`,
    `update refs/heads/${BASE_REF} ${target} ${base}`,
  ];
  if (!main && !oldTag) updates.push(`create ${ref} ${object}`);
  updates.push("prepare", "commit", "");
  // read-tree performs Git's worktree/index safety checks. Compare-and-swap
  // both refs together, rolling the checkout back if a concurrent ref moved.
  if (
    git(["symbolic-ref", "--quiet", "HEAD"], { allowFail: true }) !==
      "refs/heads/" + branch ||
    git(["rev-parse", "HEAD"]) !== current
  )
    throw Error(
      "The checkout changed during preflight. Retry from the selected branch.",
    );
  runGit(REPO, ["read-tree", "-u", "-m", current, next]);
  try {
    runGit(REPO, ["update-ref", "--stdin"], { input: updates.join("\n") });
  } catch (error) {
    runGit(REPO, ["read-tree", "-u", "-m", next, current]);
    throw error;
  }
  console.log(
    "  Updated to " +
      ref +
      " at " +
      target +
      "; verified " +
      health.total +
      " patches and " +
      health.newFiles +
      " additions.",
  );
}

try {
  withOverlayLock(update);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
