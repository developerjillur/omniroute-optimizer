import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const validator = fileURLToPath(new URL("./verify-effort-coverage.mjs", import.meta.url));
const titles = [
  "Responses Max normalization uses the same model capabilities as the Codex executor",
  "legacy and unverified models retain their existing safety ceilings",
  "other providers retain upstream literal max behavior for unknown models",
];
for (const variant of ["complete", "missing-completion", "missing-final-case"]) {
  test(`effort coverage rejects incomplete reporting: ${variant}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "effort-report-"));
    const file = path.join(directory, "fixture.tap");
    const reported = variant === "missing-final-case" ? titles.slice(0, -1) : titles;
    const marker =
      variant === "missing-completion" ? "" : "# NEXA_EFFORT_COVERAGE_COMPLETE cases=50\n";
    fs.writeFileSync(
      file,
      reported.map((title) => `# Subtest: ${title}\n`).join("") +
        marker +
        "# tests 50\n# pass 50\n# fail 0\n# cancelled 0\n# skipped 0\n"
    );
    const result = spawnSync(process.execPath, [validator, file], { encoding: "utf8" });
    assert.equal(result.status === 0, variant === "complete", result.stderr);
  });
}

const suite = (lines, totals) =>
  titles.map((title) => `# Subtest: ${title}\n`).join("") +
  "# NEXA_EFFORT_COVERAGE_COMPLETE cases=50\n" +
  lines.join("") +
  totals;
for (const [name, lines, totals, flags, passes] of [
  [
    "a runtime skip inside the whole suite is accepted",
    ["ok 7 - bun:sqlite adapter supports CRUD # SKIP bun:sqlite is only available under Bun\n"],
    "# tests 60\n# pass 59\n# fail 0\n# cancelled 0\n# skipped 1\n",
    ["--within-suite"],
    true,
  ],
  [
    "an unexplained skip inside the whole suite is rejected",
    ["ok 7 - effort case left out # SKIP\n"],
    "# tests 60\n# pass 59\n# fail 0\n# cancelled 0\n# skipped 1\n",
    ["--within-suite"],
    false,
  ],
  [
    "a skip count with no listed test is rejected",
    [],
    "# tests 60\n# pass 59\n# fail 0\n# cancelled 0\n# skipped 1\n",
    ["--within-suite"],
    false,
  ],
  [
    "the effort suite alone still accepts no skip at all",
    ["ok 7 - bun:sqlite adapter supports CRUD # SKIP bun:sqlite is only available under Bun\n"],
    "# tests 50\n# pass 49\n# fail 0\n# cancelled 0\n# skipped 1\n",
    [],
    false,
  ],
]) {
  test(`effort coverage and skipped tests: ${name}`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "effort-report-"));
    const file = path.join(directory, "fixture.tap");
    fs.writeFileSync(file, suite(lines, totals));
    const result = spawnSync(process.execPath, [validator, file, ...flags], { encoding: "utf8" });
    assert.equal(result.status === 0, passes, result.stderr);
  });
}
