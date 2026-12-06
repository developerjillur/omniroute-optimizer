#!/usr/bin/env node
// Writes overlay-inventory.json again from the tracked files under nexa/.
//
//   node nexa/tests/write-overlay-inventory.mjs           write the file
//   node nexa/tests/write-overlay-inventory.mjs --check   exit 1 when the file on disk is out of date
//
// overlay-inventory.test.mjs compares the inventory with every tracked nexa/ file byte for byte, so any change
// under nexa/ needs the inventory written again. Stage new files first (`git add`): only files git tracks are
// listed. The source and upstream fields at the top of the file are kept as they are.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const target = path.join(root, "overlay-inventory.json");

export function buildInventory(repoRoot, previous) {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "nexa/"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean)
    .sort();
  let totalNexaBytes = 0;
  const files = tracked.map((relative) => {
    const file = path.join(repoRoot, relative);
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new Error(`${relative} is tracked but is not a regular file`);
    const data = fs.readFileSync(file);
    totalNexaBytes += data.length;
    return {
      path: relative,
      mode: stat.mode & 0o111 ? "100755" : "100644",
      bytes: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
      gitBlobSha: createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex"),
    };
  });
  return { ...previous, trackedNexaFiles: files.length, totalNexaBytes, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const current = fs.readFileSync(target, "utf8");
  const next = `${JSON.stringify(buildInventory(root, JSON.parse(current)), null, 2)}\n`;
  if (process.argv.includes("--check")) {
    if (next !== current) {
      console.error("overlay-inventory.json is out of date: node nexa/tests/write-overlay-inventory.mjs");
      process.exit(1);
    }
    console.log("overlay-inventory.json matches the tracked nexa/ files");
  } else if (next === current) {
    console.log("overlay-inventory.json already matches");
  } else {
    fs.writeFileSync(target, next);
    const parsed = JSON.parse(next);
    console.log(`overlay-inventory.json written: ${parsed.trackedNexaFiles} files, ${parsed.totalNexaBytes} bytes`);
  }
}
