import test from "node:test";
import assert from "node:assert/strict";
import { createTrafficEventStream } from "../../src/mitm/inspector/eventStream.ts";
import type { WsEvent } from "../../src/mitm/inspector/types.ts";

test("event stream sends snapshot and updates, releasing subscription on abort", async () => {
  const abort = new AbortController();
  let subscriber: ((event: WsEvent) => void) | undefined;
  let released = 0;
  const stream = createTrafficEventStream(
    {
      list: () => [],
      subscribe: (fn) => {
        subscriber = fn;
        return () => {
          released++;
        };
      },
    },
    abort.signal
  );
  const reader = stream.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"snapshot"/);
  subscriber!({ type: "clear" });
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"clear"/);
  abort.abort();
  assert.equal((await reader.read()).done, true);
  assert.equal(released, 1);
});

test("event stream cancel and already-aborted clients do not leak subscribers", async () => {
  const abort = new AbortController();
  abort.abort();
  let subscribers = 0;
  const buffer = {
    list: () => [],
    subscribe: () => {
      subscribers++;
      return () => {
        subscribers--;
      };
    },
  };
  assert.equal(
    (await createTrafficEventStream(buffer, abort.signal).getReader().read()).done,
    true
  );
  assert.equal(subscribers, 0);
  const stream = createTrafficEventStream(buffer, new AbortController().signal);
  assert.equal(subscribers, 1);
  await stream.cancel();
  assert.equal(subscribers, 0);
});

test("the real inspector sends one complete snapshot in bounded chunks before subsequent events", async () => {
  const { TrafficBuffer } = await import("../../src/mitm/inspector/buffer.ts");
  const buffer = new TrafficBuffer(20);
  for (let i = 0; i < 12; i++) {
    buffer.push({
      id: String(i),
      timestamp: new Date(0).toISOString(),
      source: "agent-bridge",
      method: "POST",
      host: "localhost",
      path: "/v1/messages",
      requestHeaders: {},
      responseHeaders: {},
      requestBody: "দ".repeat(12000),
      responseBody: null,
      requestSize: 36000,
      responseSize: 0,
      status: 200,
      detectedKind: "app",
    });
  }
  const expected = buffer.list();
  const reader = createTrafficEventStream(buffer, new AbortController().signal).getReader();
  buffer.clear();
  const decoder = new TextDecoder();
  let wire = "",
    largest = 0;
  while (!wire.includes('data: {"type":"clear"}\n\n')) {
    const { done, value } = await reader.read();
    assert.equal(done, false);
    largest = Math.max(largest, value!.byteLength);
    wire += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  const events = wire
    .trimEnd()
    .split("\n\n")
    .map((x) => JSON.parse(x.slice(6)));
  assert.deepEqual(events, [{ type: "snapshot", data: expected }, { type: "clear" }]);
  assert.ok(largest < Buffer.byteLength(wire));
  assert.equal(buffer.subscriberCount(), 0);
});

test("a slow live view catches up from the ring and an event consumer keeps every update", async () => {
  for (const latestView of [true, false]) {
    const { TrafficBuffer } = await import("../../src/mitm/inspector/buffer.ts");
    const buffer = new TrafficBuffer(16);
    const reader = createTrafficEventStream(
      buffer,
      new AbortController().signal,
      latestView
    ).getReader();
    const decode = async () =>
      JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    assert.equal((await decode()).type, "snapshot");
    for (let i = 0; i < 150; i++) {
      buffer.push({
        id: String(i),
        timestamp: new Date(0).toISOString(),
        source: "agent-bridge",
        method: "GET",
        host: "localhost",
        path: "/probe",
        requestBody: null,
        requestHeaders: {},
        responseBody: null,
        responseHeaders: {},
        requestSize: 0,
        responseSize: 0,
        status: 200,
        detectedKind: "app",
      });
    }
    if (latestView) assert.deepEqual(await decode(), { type: "snapshot", data: buffer.list() });
    else for (let i = 0; i < 150; i++) assert.equal((await decode()).data.id, String(i));
    await reader.cancel();
    assert.equal(buffer.subscriberCount(), 0);
  }
});
