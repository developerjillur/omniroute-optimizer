import test from "node:test";
import assert from "node:assert/strict";
import http2 from "node:http2";
import { once } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import tls from "node:tls";
import selfsigned from "selfsigned";
import { fetch as undiciFetch, type Dispatcher } from "undici";
import { proxyFetch, type ProxyFetchDeps } from "../../open-sse/utils/proxyFetch.ts";
import { clearDispatcherCache } from "../../open-sse/utils/proxyDispatcher.ts";

async function protocolFixture(t: test.TestContext, rejectPath: string, forceH2: boolean) {
  const originalRoots = tls.getCACertificates("default");
  const keys = await selfsigned.generate([{ name: "commonName", value: "localhost" }], {
    keySize: 2048,
    algorithm: "sha256",
    extensions: [{ name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] }],
  });
  tls.setDefaultCACertificates([...originalRoots, keys.cert]);
  const flag = process.env.OMNIROUTE_UPSTREAM_HTTP2_ENABLED;
  if (forceH2) process.env.OMNIROUTE_UPSTREAM_HTTP2_ENABLED = "true";
  else delete process.env.OMNIROUTE_UPSTREAM_HTTP2_ENABLED;
  clearDispatcherCache();
  const server = http2.createSecureServer({ key: keys.private, cert: keys.cert, allowHTTP1: true });
  const sockets = new Set<Socket>();
  const requests: Array<[string, string, string]> = [];
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("request", (req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      requests.push([req.httpVersion, req.url || "", body]);
      if (req.httpVersionMajor === 2 && req.url === rejectPath && "stream" in req) {
        req.stream.once("error", () => {});
        req.stream.close(http2.constants.NGHTTP2_PROTOCOL_ERROR);
        return;
      }
      res.setHeader("x-test-protocol", req.httpVersion);
      res.end();
    });
  });
  t.after(async () => {
    clearDispatcherCache();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    tls.setDefaultCACertificates(originalRoots);
    if (flag === undefined) delete process.env.OMNIROUTE_UPSTREAM_HTTP2_ENABLED;
    else process.env.OMNIROUTE_UPSTREAM_HTTP2_ENABLED = flag;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const local = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const deps: ProxyFetchDeps = {
    // Keep logical origins distinct while sending every network byte to our TLS fixture.
    undiciFetch: async (input, init) => {
      const pathname = new URL(
        typeof input === "string" || input instanceof URL ? input : input.url
      ).pathname;
      const response = await undiciFetch(local + pathname, {
        method: init?.method,
        body: String(init?.body),
        signal: init?.signal,
        dispatcher: init?.dispatcher as Dispatcher,
      });
      await response.arrayBuffer();
      return new Response(null, {
        headers: { "x-test-protocol": response.headers.get("x-test-protocol") || "" },
      });
    },
    nativeFetch: async () => assert.fail("must never replay a generation through native fetch"),
  };
  const run = (url: string, body: string) => proxyFetch(url, { method: "POST", body }, deps);
  return { run, requests };
}

test("an HTTP/2 protocol reset changes only later direct requests to the same HTTPS origin", async (t) => {
  const { run, requests } = await protocolFixture(t, "/reject", true);
  const origin = "https://http2-recovery.test";
  await assert.rejects(run(origin + "/reject", "first-generation"), (err: Error) => {
    const cause = err.cause as NodeJS.ErrnoException;
    return cause?.code === "ERR_HTTP2_STREAM_ERROR" && /NGHTTP2_PROTOCOL_ERROR/.test(cause.message);
  });
  assert.deepEqual(requests, [["2.0", "/reject", "first-generation"]]);
  assert.equal(
    (await run(origin + "/next", "new-generation")).headers.get("x-test-protocol"),
    "1.1"
  );
  assert.equal(
    (await run(origin + ":8443/other", "separate-origin")).headers.get("x-test-protocol"),
    "2.0"
  );
  assert.deepEqual(requests, [
    ["2.0", "/reject", "first-generation"],
    ["1.1", "/next", "new-generation"],
    ["2.0", "/other", "separate-origin"],
  ]);
});


test("direct native generation negotiates HTTP/1.1 by default while independent endpoints retain HTTP/2", async (t) => {
  const { run, requests } = await protocolFixture(t, "/v1/messages", false);
  const native = "https://api.anthropic.com";
  assert.equal((await run(native + "/v1/messages?beta=true", "first")).headers.get("x-test-protocol"), "1.1");
  assert.equal((await run(native + "/v1/messages/count_tokens", "tokens")).headers.get("x-test-protocol"), "2.0");
  assert.equal((await run("https://other.test/other", "other")).headers.get("x-test-protocol"), "2.0");
  assert.deepEqual(requests, [
    ["1.1", "/v1/messages", "first"],
    ["2.0", "/v1/messages/count_tokens", "tokens"],
    ["2.0", "/other", "other"],
  ]);
  process.env.OMNIROUTE_UPSTREAM_HTTP2_ENABLED = "true";
  await assert.rejects(run(native + "/v1/messages", "opt-in"));
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3], ["2.0", "/v1/messages", "opt-in"]);
});

test("protocol preference expires, bounds retained origins, and ignores unrelated failures", async () => {
  const { prefersDirectHttp1, rememberDirectHttp2Failure } =
    await import("../../open-sse/utils/directHttp2Compatibility.ts");
  const wrapped = (code: string, message: string) =>
    new TypeError("fetch failed", { cause: Object.assign(new Error(message), { code }) });
  const protocolError = wrapped(
    "ERR_HTTP2_STREAM_ERROR",
    "Stream closed with error code NGHTTP2_PROTOCOL_ERROR"
  );
  const origin = "https://classification.test";
  for (const error of [
    new Error("NGHTTP2_PROTOCOL_ERROR"),
    wrapped("ECONNRESET", "NGHTTP2_PROTOCOL_ERROR"),
    wrapped("ERR_HTTP2_STREAM_ERROR", "NGHTTP2_CANCEL"),
    new Error("NGHTTP2_PROTOCOL_ERROR", {
      cause: Object.assign(new Error("reset"), { code: "ERR_HTTP2_STREAM_ERROR" }),
    }),
  ]) {
    rememberDirectHttp2Failure(origin, error, 700);
    assert.equal(prefersDirectHttp1(origin, 700), false);
  }
  rememberDirectHttp2Failure("http://classification.test", protocolError, 700);
  assert.equal(prefersDirectHttp1("http://classification.test", 701), false);
  rememberDirectHttp2Failure(origin, protocolError, 700);
  assert.equal(prefersDirectHttp1(origin, 700 + 15 * 60_000 - 1), true);
  assert.equal(prefersDirectHttp1(origin, 700 + 15 * 60_000), false);
  for (let i = 0; i <= 128; i++) {
    rememberDirectHttp2Failure(`https://bounded-${i}.test`, protocolError, 800);
  }
  assert.equal(prefersDirectHttp1("https://bounded-0.test", 801), false);
  assert.equal(prefersDirectHttp1("https://bounded-1.test", 801), true);
  assert.equal(prefersDirectHttp1("https://bounded-128.test", 801), true);
});

test("a delivered response with a failed body or a canceled request does not change the next protocol", async () => {
  const { prefersDirectHttp1 } = await import("../../open-sse/utils/directHttp2Compatibility.ts");
  const cause = Object.assign(new Error("Stream closed with error code NGHTTP2_PROTOCOL_ERROR"), {
    code: "ERR_HTTP2_STREAM_ERROR",
  });
  const error = new TypeError("fetch failed", { cause });
  const origin = "https://body-failure.test";
  const response = await proxyFetch(
    origin,
    { method: "POST", body: "{}" },
    {
      undiciFetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(error);
            },
          })
        ),
      nativeFetch: async () => assert.fail("must not repeat the POST"),
    }
  );
  await assert.rejects(response.text(), { message: "fetch failed" });
  assert.equal(prefersDirectHttp1(origin), false);
  const controller = new AbortController();
  await assert.rejects(
    proxyFetch(
      origin,
      { method: "POST", body: "{}", signal: controller.signal },
      {
        undiciFetch: async () => {
          controller.abort();
          throw error;
        },
        nativeFetch: async () => assert.fail("must not repeat the canceled POST"),
      }
    )
  );
  assert.equal(prefersDirectHttp1(origin), false);
});

test("selective pool eviction refreshes the affected HTTP/1 normal and retry pools", async () => {
  const { getDirectHttp1Dispatcher } =
    await import("../../open-sse/utils/directHttp2Compatibility.ts");
  const { evictDispatcherPool } = await import("../../open-sse/utils/proxyDispatcherCache.ts");
  const local = getDirectHttp1Dispatcher("service.internal", false);
  const normal = getDirectHttp1Dispatcher("cloud.test", false);
  const retry = getDirectHttp1Dispatcher("cloud.test", true);
  assert.notEqual(retry, normal);
  evictDispatcherPool("cloud");
  assert.notEqual(getDirectHttp1Dispatcher("cloud.test", false), normal);
  assert.notEqual(getDirectHttp1Dispatcher("cloud.test", true), retry);
  assert.equal(getDirectHttp1Dispatcher("service.internal", false), local);
  clearDispatcherCache();
});
