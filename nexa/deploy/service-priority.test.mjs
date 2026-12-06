import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, "omni-daemon-priority.sh");
const KEY = "<key>ProcessType</key><string>Interactive</string>";
const run = (...args) => spawnSync("/bin/bash", [tool, ...args], { encoding: "utf8" });

test("every plist template in this deploy folder starts its job at app priority", () => {
  const result = run("--check-templates", here);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok\s+omni-ctl\.sh writes ProcessType=Interactive/);
  assert.match(result.stdout, /ok\s+install-native-ingress\.sh writes ProcessType=Interactive/);
});

test("a template that loses the key fails the check and is named", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-priority-"));
  try {
    for (const name of ["omni-ctl.sh", "install-native-ingress.sh"]) {
      const text = fs.readFileSync(path.join(here, name), "utf8");
      assert.ok(text.includes(KEY), `${name} must carry the key`);
      fs.writeFileSync(path.join(dir, name), name === "omni-ctl.sh" ? text.replace(KEY, "") : text);
    }
    const result = run("--check-templates", dir);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /FAIL\s+omni-ctl\.sh/);
    assert.match(result.stdout, /ok\s+install-native-ingress\.sh/);
    fs.rmSync(path.join(dir, "install-native-ingress.sh"));
    const missing = run("--check-templates", dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /MISSING\s+install-native-ingress\.sh/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the service plist that omni-ctl.sh renders is a valid plist with ProcessType=Interactive", () => {
  const source = fs.readFileSync(path.join(here, "omni-ctl.sh"), "utf8");
  const fn = source.match(/^render_plist\(\) \{\n[\s\S]*?\n\}\n/m);
  assert.ok(fn, "render_plist not found");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-priority-"));
  try {
    const plist = path.join(dir, "service.plist");
    const shell = spawnSync(
      "/bin/bash",
      ["-c", `${fn[0]}\nrender_plist > "$1"`, "render", plist],
      {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          LABEL: "com.example.router",
          NODE_BIN: "/usr/local/bin/node",
          CLI: "/opt/router/bin/omniroute.mjs",
          DATA_DIR: "/tmp/router-data",
          PORT: "28128",
          HOST: "127.0.0.1",
          SVC_PATH: "/usr/bin:/bin",
          LOG_DIR: "/tmp/router-logs",
        },
      }
    );
    assert.equal(shell.status, 0, shell.stderr);
    const text = fs.readFileSync(plist, "utf8");
    assert.ok(text.includes(KEY));
    assert.ok(text.indexOf(KEY) > text.indexOf("</dict>\n  <key>WorkingDirectory</key>"), "top-level key, after the environment");
    if (process.platform === "darwin") {
      const read = spawnSync("/usr/bin/plutil", ["-extract", "ProcessType", "raw", "-o", "-", plist], { encoding: "utf8" });
      assert.equal(read.status, 0, read.stderr);
      assert.equal(read.stdout.trim(), "Interactive");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an unknown argument is a usage error, and the root mode refuses a normal user", () => {
  const unknown = run("--nope");
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /usage:/);
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    const asUser = run();
    assert.equal(asUser.status, 1);
    assert.match(asUser.stdout, /run as root/);
  }
});
