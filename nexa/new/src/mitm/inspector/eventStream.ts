import { setImmediate as yieldEventLoop } from "node:timers/promises";
import type { WsEvent } from "./types.ts";

type Snapshot = Extract<WsEvent, { type: "snapshot" }>;
interface EventBuffer {
  list(): Snapshot["data"];
  subscribe(callback: (event: WsEvent) => void): () => void;
}

const SNAPSHOT_CHUNK_CHARS = 64 * 1024;
const MAX_PENDING_VIEW_EVENTS = 128;
const encoder = new TextEncoder();

// Split only between JSON values. EventSource receives one complete snapshot,
// while the server can handle other requests between chunks of a large one.
async function* encodeEvent(event: WsEvent | null) {
  if (!event || event.type !== "snapshot") {
    yield encoder.encode(event ? `data: ${JSON.stringify(event)}\n\n` : ": heartbeat\n\n");
    return;
  }
  let chunk = 'data: {"type":"snapshot","data":[';
  for (const [index, entry] of event.data.entries()) {
    chunk += (index ? "," : "") + JSON.stringify(entry);
    if (chunk.length >= SNAPSHOT_CHUNK_CHARS) {
      yield encoder.encode(chunk);
      chunk = "";
      await yieldEventLoop();
    }
  }
  yield encoder.encode(chunk + "]}\n\n");
}

/** The live table can catch up from the ring. Recording clients receive events in order. */
export function createTrafficEventStream(
  buffer: EventBuffer,
  signal: AbortSignal,
  latestView = false
): ReadableStream<Uint8Array> {
  let pending: (WsEvent | null)[] = [];
  let current: ReturnType<typeof encodeEvent> | undefined;
  let resync = false;
  let ended = false;
  let wake: (() => void) | undefined;
  let unsubscribe = () => {};
  let close = () => {};
  let detach = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        detach = () => {
          if (ended) return;
          ended = true;
          unsubscribe();
          if (heartbeat) clearInterval(heartbeat);
          signal.removeEventListener("abort", close);
          pending = [];
          current = undefined;
          wake?.();
        };
        close = () => {
          if (ended) return;
          detach();
          controller.close();
        };
        if (signal.aborted) {
          close();
          return;
        }
        let gotSnapshot = false;
        const offer = (event: WsEvent) => {
          if (ended || resync) return;
          if (event.type === "snapshot") gotSnapshot = true;
          if (latestView && pending.length >= MAX_PENDING_VIEW_EVENTS) {
            pending = [];
            resync = true;
          } else {
            pending.push(event);
          }
          wake?.();
        };
        signal.addEventListener("abort", close, { once: true });
        unsubscribe = buffer.subscribe(offer);
        if (ended) {
          unsubscribe();
          return;
        }
        if (!gotSnapshot) offer({ type: "snapshot", data: buffer.list() });
        heartbeat = setInterval(() => {
          if (wake && !pending.length && !resync) {
            pending.push(null);
            wake();
          }
        }, 15_000);
        heartbeat.unref();
      },
      async pull(controller) {
        while (!ended) {
          if (!current) {
            if (resync) {
              current = encodeEvent({ type: "snapshot", data: buffer.list() });
              resync = false;
            } else if (pending.length) {
              current = encodeEvent(pending.shift() ?? null);
            } else {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
              wake = undefined;
              continue;
            }
          }
          let next;
          try {
            next = await current.next();
          } catch (error) {
            detach();
            throw error;
          }
          if (ended) return;
          if (next.done) {
            current = undefined;
          } else {
            controller.enqueue(next.value);
            return;
          }
        }
      },
      cancel() {
        detach();
      },
    },
    { highWaterMark: 0 }
  );
}
