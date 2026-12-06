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
    const anchor = text.indexOf("</dict>\n  <key>WorkingDirectory</key>");
    assert.ok(anchor >= 0, "the end of EnvironmentVariables followed by WorkingDirectory must be present");
    assert.ok(text.indexOf(KEY) > anchor, "a top-level key, after the environment dictionary");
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

// The root mode edits and reloads launchd daemons. These run it against a folder of stand-in plists with a
// stand-in launchctl on PATH. plutil exists only on macOS, so they are registered there only.
if (process.platform === "darwin") {
  const LABELS = ["com.nexalance.omniroute-native-ingress", "com.nexalance.omni-local"];
  const plistText = (label, withKey) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${label}</string>\n<key>ProgramArguments</key><array><string>/usr/bin/true</string></array>\n${withKey ? KEY + "\n" : ""}<key>RunAtLoad</key><true/>\n</dict></plist>\n`;
  // State: <state>/<label>.job holds "pid spawn-type". Flags: <state>/fail-interactive, <state>/stuck.
  const fakeLaunchctl = `#!/bin/bash
state="$FAKE_STATE"; cmd="$1"; shift
case "$cmd" in
  print) label="\${1#system/}"; [ -f "$state/$label.job" ] || exit 113
         read -r pid kind < "$state/$label.job"; printf '\\tpid = %s\\n\\tspawn type = %s\\n' "$pid" "$kind" ;;
  bootout) label="\${1#system/}"; [ -f "$state/stuck" ] || rm -f "$state/$label.job" ;;
  bootstrap) plist="$2"; label="$(basename "$plist" .plist)"
         [ -f "$state/$label.job" ] && exit 5
         if grep -q 'ProcessType' "$plist"; then
           [ -f "$state/fail-interactive" ] && exit 5
           echo "4242 interactive (4)" > "$state/$label.job"
         else echo "4141 daemon (3)" > "$state/$label.job"; fi ;;
esac
exit 0
`;
  function sandbox({ withKey = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omni-priority-root-"));
    for (const sub of ["bin", "state", "daemons", "logs"]) fs.mkdirSync(path.join(dir, sub));
    fs.writeFileSync(path.join(dir, "bin/launchctl"), fakeLaunchctl, { mode: 0o755 });
    for (const label of LABELS) {
      fs.writeFileSync(path.join(dir, "daemons", `${label}.plist`), plistText(label, withKey));
      fs.writeFileSync(path.join(dir, "state", `${label}.job`), "4141 daemon (3)\n");
    }
    const runRoot = () =>
      spawnSync("/bin/bash", [tool], {
        encoding: "utf8",
        env: {
          PATH: `${path.join(dir, "bin")}:/usr/bin:/bin`,
          FAKE_STATE: path.join(dir, "state"),
          OMNI_DAEMON_DIR: path.join(dir, "daemons"),
          OMNI_PRIORITY_LOG_DIR: path.join(dir, "logs"),
          OMNI_PRIORITY_WAIT: "1",
          OMNI_PRIORITY_START_WAIT: "1",
          OMNI_PRIORITY_SETTLE: "0",
        },
      });
    const job = (label) => fs.readFileSync(path.join(dir, "state", `${label}.job`), "utf8").trim();
    const plist = (label) => fs.readFileSync(path.join(dir, "daemons", `${label}.plist`), "utf8");
    const backups = () => fs.readdirSync(path.join(dir, "daemons")).filter((name) => name.endsWith(".bak"));
    return { dir, runRoot, job, plist, backups };
  }

  test("root mode adds the key, keeps a copy, reloads both daemons, and a second run changes nothing", () => {
    const box = sandbox();
    try {
      const first = box.runRoot();
      assert.equal(first.status, 0, first.stdout + first.stderr);
      for (const label of LABELS) {
        assert.ok(box.plist(label).includes("<key>ProcessType</key>"), label);
        assert.equal(box.job(label), "4242 interactive (4)", label);
      }
      assert.equal(box.backups().length, 2);
      const second = box.runRoot();
      assert.equal(second.status, 0, second.stdout + second.stderr);
      assert.equal((second.stdout.match(/already Interactive/g) || []).length, 2);
      assert.equal(box.backups().length, 2, "no second copy when nothing is edited");
    } finally {
      fs.rmSync(box.dir, { recursive: true, force: true });
    }
  });

  test("a plist that already has the key but whose job started without it is reloaded, not skipped", () => {
    const box = sandbox({ withKey: true });
    try {
      const result = box.runRoot();
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /running job is not interactive: reloading it/);
      for (const label of LABELS) assert.equal(box.job(label), "4242 interactive (4)", label);
      assert.equal(box.backups().length, 0, "the plist was not edited, so no copy is made");
    } finally {
      fs.rmSync(box.dir, { recursive: true, force: true });
    }
  });

  test("a daemon that does not start with the key gets its previous plist back and is loaded again", () => {
    const box = sandbox();
    try {
      fs.writeFileSync(path.join(box.dir, "state", "fail-interactive"), "");
      const result = box.runRoot();
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal((result.stdout.match(/previous state restored and loaded/g) || []).length, 2);
      for (const label of LABELS) {
        assert.ok(!box.plist(label).includes("ProcessType"), `${label}: the old plist is back`);
        assert.equal(box.job(label), "4141 daemon (3)", `${label}: running again`);
      }
    } finally {
      fs.rmSync(box.dir, { recursive: true, force: true });
    }
  });

  test("an old job that never stops is reported and no second copy of it is started", () => {
    const box = sandbox();
    try {
      fs.writeFileSync(path.join(box.dir, "state", "stuck"), "");
      const result = box.runRoot();
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal((result.stdout.match(/old job is still loaded after 1s/g) || []).length, 2);
      for (const label of LABELS) assert.equal(box.job(label), "4141 daemon (3)", label);
    } finally {
      fs.rmSync(box.dir, { recursive: true, force: true });
    }
  });
}
