"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");

const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
const frame = (data) =>
  "event: " + data.type + "\ndata: " + JSON.stringify(data) + "\n\n";
const start = frame({
  type: "message_start",
  message: {
    id: "msg_fixture",
    type: "message",
    role: "assistant",
    content: [],
  },
});
const delta = frame({
  type: "content_block_delta",
  index: 0,
  delta: { type: "text_delta", text: "hello" },
});
const stop = frame({ type: "message_stop" });

test(
  "Claude messages bound silence while allowing sustained model progress",
  { timeout: 70000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-silence-"));
    const mitm = path.join(root, "mitm");
    fs.mkdirSync(mitm);
    const cert = path.join(mitm, "server.crt");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-keyout",
        path.join(mitm, "server.key"),
        "-out",
        cert,
        "-subj",
        "/CN=api.anthropic.com",
        "-addext",
        "subjectAltName=DNS:api.anthropic.com",
      ],
      { stdio: "ignore" },
    );
    const ca = fs.readFileSync(cert);
    fs.writeFileSync(
      path.join(mitm, "targets.json"),
      JSON.stringify({
        targets: [{ id: "claude-code", hosts: ["api.anthropic.com"] }],
      }),
    );
    fs.writeFileSync(
      path.join(root, "db.json"),
      JSON.stringify({
        mitmAlias: {
          "claude-code": {
            "claude-fable-5-2": "cc/claude-fable-5-2",
            "claude-sonnet-5-5": "agy/gemini-4-neon-high",
          },
        },
      }),
    );
    const aborted = new Set();
    const router = http.createServer(async (req, res) => {
      let input = "";
      for await (const bytes of req) input += bytes;
      const mode = JSON.parse(input).messages.at(-1).content;
      let repeat;
      res.once("close", () => {
        clearInterval(repeat);
        aborted.add(mode);
      });
      if (req.url.split("?")[0] === "/v1/messages/count_tokens") {
        if (mode === "count-headers") return;
        res.writeHead(200, { "content-type": "application/json" });
        if (mode === "count-body") res.write('{"input_tokens":');
        else if (mode === "count-invalid") res.end('{"input_tokens":null}');
        else res.end('{"input_tokens":37}');
        return;
      }
      if (mode === "upstream-504") {
        res.writeHead(504, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "Upstream timed out" } }));
        return;
      }
      if (mode === "headers") return;
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (mode === "healthy") {
        res.write(start);
        let count = 0;
        repeat = setInterval(() => {
          res.write(delta);
          if (++count === 5) {
            clearInterval(repeat);
            res.end(stop);
          }
        }, 320);
        return;
      }
      if (mode === "partial" || mode === "child")
        res.write(start + delta + "event: content_block_delta\ndata: {");
      else {
        res.write(": heartbeat\n\n");
        repeat = setInterval(
          () => res.write(frame({ type: "ping" }) + ": ping\n\n"),
          100,
        );
      }
    });
    const routerPort = await listen(router);
    t.after(() => {
      router.closeAllConnections();
      router.close();
    });
    const reservation = http.createServer();
    const proxyPort = await listen(reservation);
    await new Promise((done) => reservation.close(done));
    const child = spawn(
      process.execPath,
      [path.resolve("src/mitm/server.cjs")],
      {
        env: {
          ...process.env,
          DATA_DIR: root,
          MITM_TARGET_AGENT: "claude-code",
          MITM_LOCAL_HOST: "127.0.0.1",
          MITM_LOCAL_PORT: String(proxyPort),
          MITM_CERT_MODE: "legacy",
          OMNIROUTE_BASE_URL: "http://127.0.0.1:" + routerPort,
          ROUTER_API_KEY: "fixture",
          MITM_CLAUDE_PROGRESS_TIMEOUT_MS: "1000",
          MITM_COUNT_TOKENS_TIMEOUT_MS: "1000",
          MITM_IDLE_TIMEOUT_MS: "500",
          INSPECTOR_INTERNAL_INGEST_TOKEN: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stderr.resume();
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
    });
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(Error("bridge not ready")), 30000);
      child.stdout.on("data", (data) => {
        if (data.toString().includes("MITM ready")) {
          clearTimeout(timer);
          ok();
        }
      });
      child.once("exit", () => {
        clearTimeout(timer);
        fail(Error("early bridge exit"));
      });
    });
    function request(mode, stream = true) {
      const isChild = mode === "child";
      const payload = {
        model: isChild ? "claude-sonnet-5-5" : "claude-fable-5-2",
        stream,
        max_tokens: 128,
        thinking: { type: "adaptive" },
        messages: [
          {
            role: "assistant",
            content: [
              { type: "tool_use", id: "tool_saved", name: "Read", input: {} },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "tool_saved",
                content: "private",
              },
            ],
          },
          { role: "user", content: mode },
        ],
      };
      return new Promise((ok, fail) => {
        const req = https.request(
          {
            host: "127.0.0.1",
            port: proxyPort,
            ca,
            servername: "api.anthropic.com",
            path: mode.startsWith("count-") ? "/v1/messages/count_tokens?beta=true" : "/v1/messages?beta=true",
            method: "POST",
            headers: {
              host: "api.anthropic.com",
              ...(isChild ? { "x-claude-code-agent-id": "a_test" } : {}),
            },
          },
          (res) => {
            let body = "";
            res.on("data", (b) => (body += b));
            res.once("error", fail);
            res.once("end", () =>
              ok({ status: res.statusCode, headers: res.headers, body }),
            );
          },
        );
        req.once("error", fail);
        const timer = setTimeout(
          () => req.destroy(Error("client patience exceeded")),
          4200,
        );
        req.once("close", () => clearTimeout(timer));
        req.end(JSON.stringify(payload));
      });
    }
    await t.test("native counts relay JSON and preserve errors before headers", async () => {
      const reply = await request("count-ok", false);
      assert.equal(reply.status, 200);
      assert.deepEqual(JSON.parse(reply.body), { input_tokens: 37 });
      const invalid = await request("count-invalid", false);
      assert.equal(invalid.status, 502);
      assert.equal(JSON.parse(invalid.body).error.code, "agent_bridge_invalid_token_count");
    });
    for (const mode of ["count-headers", "count-body"]) {
      await t.test(mode + " receives a bounded count error without a partial 200", async () => {
        const reply = await request(mode, false);
        assert.equal(reply.status, 504);
        assert.equal(reply.headers["x-should-retry"], "false");
        assert.equal(JSON.parse(reply.body).error.code, "agent_bridge_count_timeout");
      });
    }
    await t.test("router deadline reaches the parent without implicit SDK retries", async () => {
      const result = await request("upstream-504");
      assert.equal(result.status, 504);
      assert.equal(result.headers["x-should-retry"], "false");
      assert.equal(JSON.parse(result.body).error.message, "Upstream timed out");
    });
    for (const [mode, stream] of [
      ["headers", true],
      ["heartbeat", true],
      ["buffered", false],
    ]) {
      await t.test(mode, async () => {
        const res = await request(mode, stream);
        assert.equal(res.status, 504);
        assert.equal(res.headers["x-should-retry"], "false");
        const error = JSON.parse(res.body);
        assert.equal(error.type, "error");
        assert.equal(error.error.code, "agent_bridge_no_progress");
        assert.match(error.error.message, /no model (?:output|progress)/i);
      });
    }
    for (const mode of ["partial", "child"]) {
      await t.test(mode, async () => {
        const res = await request(mode);
        assert.equal(res.status, 200);
        assert.ok(res.body.startsWith(start + delta));
        const suffix = res.body.slice((start + delta).length);
        assert.match(suffix, /^event: error\n/);
        const error = JSON.parse(suffix.split("\ndata: ")[1].trim());
        assert.equal(error.error.code, "agent_bridge_no_progress");
        if (mode === "child") {
          assert.match(error.error.message, /tool_saved/);
          assert.doesNotMatch(error.error.message, /private/);
        }
      });
    }
    await t.test("ongoing content outlives the inactivity limit", async () => {
      const res = await request("healthy");
      assert.equal(res.status, 200);
      assert.equal(res.body, start + delta.repeat(5) + stop);
    });
    await t.test("an incomplete TLS handshake is still reaped", async () => {
    const socket = net.connect(proxyPort, "127.0.0.1");
    try {
      // A peer can disappear before sending the rest of its ClientHello.
      socket.write(Buffer.from([22, 3, 3, 0, 255]));
      await once(socket, "close", { signal: AbortSignal.timeout(4000) });
    } finally {
      socket.destroy();
    }
  });
  for (const mode of ["headers", "heartbeat", "buffered", "partial", "child", "count-headers", "count-body"])
      assert.ok(aborted.has(mode), mode + " upstream was cancelled");
  },
);
