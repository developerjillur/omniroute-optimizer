"use strict";

// Limit the wait for model work, independently of transport heartbeat traffic.
const configured = Number(process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS);
const timeoutMs =
  Number.isSafeInteger(configured) &&
  configured >= 1000 &&
  configured <= 1_290_000
    ? configured
    : 120_000;

function watchProgress(controller) {
  let timer;
  let error;
  let phase = "waiting for router response headers";
  let remaining = timeoutMs;
  let startedAt;

  function resume() {
    if (error || timer || controller.signal.aborted) return;
    startedAt = performance.now();
    timer = setTimeout(() => {
      error = Object.assign(
        new Error(
          `Agent Bridge received no model progress for ${timeoutMs / 1000}s while ${phase}. Check the last completed step before retrying.`,
        ),
        { code: "agent_bridge_no_progress", statusCode: 504, retryable: false },
      );
      controller.abort(error);
    }, remaining);
    timer.unref();
  }
  function pause() {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    remaining = Math.max(0, remaining - (performance.now() - startedAt));
  }
  function progress() {
    pause();
    remaining = timeoutMs;
    phase = "waiting for the next model output";
    resume();
  }
  resume();
  return {
    pause,
    resume,
    progress,
    headersReceived() {
      phase = "waiting for the first model output";
    },
    get error() {
      return error;
    },
  };
}

// Anthropic ping, message envelopes, empty text starts and usage-only updates
// keep a connection live but cannot establish that the model is progressing.
function isModelProgress(event) {
  const block = event?.content_block;
  if (event?.type === "content_block_start") {
    return Boolean(
      block?.name ||
      block?.text ||
      block?.thinking ||
      block?.data ||
      block?.content,
    );
  }
  if (event?.type === "content_block_delta") {
    const d = event.delta;
    return Boolean(
      d?.text ||
      d?.thinking ||
      d?.partial_json ||
      d?.signature ||
      d?.citation ||
      d?.content,
    );
  }
  return (
    event?.type === "message_stop" ||
    event?.type === "error" ||
    (event?.type === "message_delta" && Boolean(event.delta?.stop_reason))
  );
}

module.exports = { timeoutMs, watchProgress, isModelProgress };
