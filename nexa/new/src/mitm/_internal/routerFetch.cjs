"use strict";

// Pair fetch and Agent from the same version; Node's bundled dispatcher ABI
// differs between supported runtimes.
const { Agent, fetch } = require("undici");

// Leave room for the backend's bounded 21-minute active stream budget.
// The native ingress grants a 22-minute idle window only to this local backend.
const configured = Number(process.env.MITM_ROUTER_TIMEOUT_MS);
const isConfigured = Number.isInteger(configured) && configured >= 1000 && configured <= 1_290_000;
const timeoutMs = isConfigured ? configured : 540000;
const nativeBufferedTimeoutMs = isConfigured ? configured : 1_290_000;
const configuredCountMs = Number(process.env.MITM_COUNT_TOKENS_TIMEOUT_MS);
const tokenCountTimeoutMs =
  Number.isSafeInteger(configuredCountMs) &&
  configuredCountMs >= 1000 &&
  configuredCountMs <= 1_290_000
    ? configuredCountMs
    : 30_000;
const dispatchers = new Map();

function transportCode(error) {
  return error?.cause?.code || error?.code || "";
}

async function fetchRouter(url, options, { buffered = false, nativeThinking = false } = {}) {
  const budget = buffered && nativeThinking ? nativeBufferedTimeoutMs : timeoutMs;
  if (!dispatchers.has(budget))
    dispatchers.set(budget, new Agent({ headersTimeout: budget, bodyTimeout: budget }));
  const dispatcher = dispatchers.get(budget);
  const deadline = buffered ? AbortSignal.timeout(budget) : undefined;
  const signal = deadline
    ? options.signal
      ? AbortSignal.any([options.signal, deadline])
      : deadline
    : options.signal;
  try {
    return await fetch(url, { ...options, dispatcher, signal });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const timedOut =
      deadline?.aborted ||
      ["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(transportCode(error));
    const failure = new Error(
      timedOut
        ? "Agent Bridge timed out waiting for the selected model. Retry the request; the conversation is preserved."
        : "Agent Bridge could not reach the local router. Check the OmniRoute service and retry."
    );
    failure.statusCode = timedOut ? 504 : 502;
    failure.code = timedOut ? "agent_bridge_timeout" : "agent_bridge_transport_error";
    if (timedOut) failure.retryable = false;
    failure.cause = error;
    throw failure;
  }
}

// The token-count API has one small JSON result. Finish reading it before
// sending any headers so a partial count can never look like a successful 200.
async function fetchRouterTokenCount(url, options) {
  const timeout = AbortSignal.timeout(tokenCountTimeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let reader;
  function invalid() {
    return Object.assign(
      new Error("The local router returned an incomplete or invalid token count."),
      {
        code: "agent_bridge_invalid_token_count",
        statusCode: 502,
        retryable: false,
      }
    );
  }
  try {
    const response = await fetchRouter(url, { ...options, signal });
    reader = response.body?.getReader();
    const chunks = [];
    let bytes = 0;
    if (reader) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 65536) throw invalid();
        chunks.push(value);
      }
    }
    const data = Buffer.concat(chunks, bytes);
    if (response.ok) {
      let count;
      try {
        count = JSON.parse(data.toString("utf8")).input_tokens;
      } catch {
        throw invalid();
      }
      if (!Number.isSafeInteger(count) || count < 0) throw invalid();
    }
    return new Response(bytes ? data : null, {
      status: response.status,
      headers: response.headers,
    });
  } catch (error) {
    if (timeout.aborted && !options.signal?.aborted) {
      throw Object.assign(
        new Error("The local router did not finish the token count before its deadline."),
        {
          code: "agent_bridge_count_timeout",
          statusCode: 504,
          retryable: false,
        }
      );
    }
    if (reader && !signal.aborted && !String(error?.code || "").startsWith("agent_bridge_"))
      throw invalid();
    throw error;
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

module.exports = {
  fetchRouter,
  fetchRouterTokenCount,
  timeoutMs,
  nativeBufferedTimeoutMs,
  tokenCountTimeoutMs,
};
