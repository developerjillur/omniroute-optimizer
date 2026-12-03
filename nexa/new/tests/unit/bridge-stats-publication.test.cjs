const test = require("node:test");
const assert = require("node:assert/strict");
const { createStatsPublisher } = require("../../src/mitm/_internal/statsPublisher.cjs");

test("a request burst publishes the latest counters in a single write", async () => {
  let total = 0;
  const saved = [];
  const publisher = createStatsPublisher(
    () => total,
    async (snapshot) => saved.push(snapshot)
  );
  for (let i = 0; i < 100; i++) {
    total++;
    publisher.schedule();
  }
  await publisher.flush();
  assert.deepEqual(saved, [100]);
});

test("updates during a slow write are ordered and the final counters are flushed", async () => {
  let total = 1,
    release;
  const first = new Promise((resolve) => {
    release = resolve;
  });
  const saved = [];
  const publisher = createStatsPublisher(
    () => total,
    async (snapshot) => {
      if (snapshot === 1) await first;
      saved.push(snapshot);
    }
  );
  publisher.schedule();
  const a = publisher.flush();
  total = 2;
  publisher.schedule();
  const b = publisher.flush();
  release();
  await Promise.all([a, b]);
  assert.deepEqual(saved, [1, 2]);
});

test("a failed best-effort write does not block a later publication", async () => {
  let writes = 0;
  const publisher = createStatsPublisher(
    () => 3,
    async () => {
      if (++writes === 1) throw new Error("temporary");
    }
  );
  publisher.schedule();
  await publisher.flush();
  publisher.schedule();
  await publisher.flush();
  assert.equal(writes, 2);
});
