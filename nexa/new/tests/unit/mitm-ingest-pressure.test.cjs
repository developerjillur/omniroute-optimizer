const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { postIngestEntry, getIngestFailureCount } = require("../../src/mitm/_internal/ingest.cjs");

const base = "http://127.0.0.1";
test("slow Inspector delivery bounds concurrent fetches and preserves normal bursts in order", async () => {
  let active = 0,
    peak = 0;
  const started = [];
  const releases = [];
  const fetchCapture = async (_url, options) => {
    active++;
    peak = Math.max(peak, active);
    started.push(JSON.parse(options.body).id);
    await new Promise((resolve) => releases.push(resolve));
    active--;
    return { ok: true };
  };
  const work = Array.from({ length: 48 }, (_, id) =>
    postIngestEntry(base, "fixture", { id }, fetchCapture)
  );
  const initial = started.length;
  while (started.length < work.length || releases.length) {
    for (const release of releases.splice(0)) release();
    await nextTurn();
  }
  assert.ok((await Promise.all(work)).every(Boolean));
  assert.ok(initial > 0 && peak <= 16, `observed ${peak} concurrent requests`);
  assert.deepEqual(
    started,
    Array.from({ length: 48 }, (_, id) => id)
  );
});

test("a saturated capture queue reports undeliverable previews and recovers", async () => {
  const before = getIngestFailureCount();
  let unblock;
  const stalled = new Promise((resolve) => {
    unblock = resolve;
  });
  const capture = () => stalled.then(() => ({ ok: true }));
  const work = Array.from({ length: 100 }, (_, id) =>
    postIngestEntry(base, "fixture", { id }, capture)
  );
  unblock();
  const results = await Promise.all(work);
  assert.ok(results.includes(true) && results.includes(false));
  assert.equal(results.filter((v) => !v).length, getIngestFailureCount() - before);
  assert.equal(await postIngestEntry(base, "fixture", {}, capture), true);
});

test("Inspector transport receives a deadline and releases successful and rejected response bodies", async () => {
  for (const ok of [true, false]) {
    let disposed = false;
    let signal;
    const result = await postIngestEntry(base, "fixture", {}, async (_url, opts) => {
      signal = opts.signal;
      return {
        ok,
        status: ok ? 200 : 403,
        body: new ReadableStream({
          cancel() {
            disposed = true;
          },
        }),
      };
    });
    assert.equal(result, ok);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(disposed, true);
  }
});

test("a local Inspector that never sends headers releases its slot within the delivery budget", async () => {
  const http = require("node:http");
  const server = http.createServer((req) => req.resume());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const before = getIngestFailureCount();
  const start = performance.now();
  try {
    const ok = await postIngestEntry(url, "fixture", { id: "silent" }, (resource, options) => {
      // Bounds the regression test itself if the production deadline goes missing.
      return fetch(resource, { ...options, signal: options.signal ?? AbortSignal.timeout(12_000) });
    });
    const elapsed = performance.now() - start;
    assert.equal(ok, false);
    assert.equal(getIngestFailureCount(), before + 1);
    assert.ok(elapsed < 10_000, `silent capture took ${elapsed} ms`);
    assert.equal(await postIngestEntry(url, "fixture", {}, async () => ({ ok: true })), true);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
