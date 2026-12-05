import { Agent, type Dispatcher } from "undici";
import {
  createRoundRobinDirectDispatcher,
  getDefaultDispatcherConnectionLimit,
  getDispatcherOptions,
  isLocalEgressHostname,
} from "./proxyDispatcher.ts";
import {
  directHttp1CacheKey,
  getDispatcherCache,
  setDispatcherCacheEntry,
} from "./proxyDispatcherCache.ts";

const http1Until = new Map<string, number>();
const COOLDOWN_MS = 15 * 60_000;
const MAX_ORIGINS = 128;

export function prefersDirectHttp1(origin: string, now = Date.now()): boolean {
  const until = http1Until.get(origin);
  if (until === undefined) return false;
  if (now < until) return true;
  http1Until.delete(origin);
  return false;
}

export function rememberDirectHttp2Failure(origin: string, error: unknown, now = Date.now()): void {
  if (!origin.startsWith("https://")) return;
  let cause = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth++) {
    if (
      "code" in cause &&
      cause.code === "ERR_HTTP2_STREAM_ERROR" &&
      /\bNGHTTP2_PROTOCOL_ERROR\b/.test(cause.message)
    ) {
      http1Until.delete(origin);
      if (http1Until.size >= MAX_ORIGINS) {
        const oldest = http1Until.keys().next().value;
        if (oldest !== undefined) http1Until.delete(oldest);
      }
      http1Until.set(origin, now + COOLDOWN_MS);
      return;
    }
    cause = cause.cause;
  }
}

export function getDirectHttp1Dispatcher(hostname: string, retry: boolean): Dispatcher {
  const scope = isLocalEgressHostname(hostname) ? "local" : "cloud";
  const key = directHttp1CacheKey(scope, retry);
  const cached = getDispatcherCache().get(key);
  if (cached) return cached;
  const defaults = getDispatcherOptions(hostname);
  const options = { ...defaults, allowH2: false, connect: { ...defaults.connect, allowH2: false } };
  const dispatcher = retry
    ? new Agent({ ...options, keepAliveTimeout: 1, keepAliveMaxTimeout: 1, pipelining: 0 })
    : createRoundRobinDirectDispatcher(getDefaultDispatcherConnectionLimit(), options);
  setDispatcherCacheEntry(key, dispatcher);
  return dispatcher;
}
