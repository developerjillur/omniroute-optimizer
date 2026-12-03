#!/usr/bin/env node
// nexa/apply.mjs — apply the overlay onto the pristine base (in place).
//   node nexa/apply.mjs            apply patches + copy new files (tree becomes APPLIED; run restore after)
//   node nexa/apply.mjs --check    dry-run: check patches and new files against the current base
import { applyOverlay, checkPatches } from "./lib/overlay.mjs";

const check = process.argv.includes("--check");
if (check) {
  const { total, newFiles, failed } = checkPatches();
  if (failed.length === 0) {
    console.log(
      `  ✓ ${total} patches and ${newFiles} additions are compatible with the pristine base`,
    );
    process.exit(0);
  }
  console.error(`  ✗ overlay preflight failed:`);
  for (const f of failed)
    console.error(
      `    • ${f.patch}  →  ${f.target}\n      ${f.reason.split("\n")[0]}`,
    );
  process.exit(1);
} else {
  applyOverlay();
}
