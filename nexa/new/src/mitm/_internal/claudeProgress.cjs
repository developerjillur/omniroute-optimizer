"use strict";

const { scheduleNetworkDeadline } = require("./networkDeadline.cjs");

// Limit the wait for model work, independently of transport heartbeat traffic.
const configured = Number(process.env.MITM_CLAUDE_PROGRESS_TIMEOUT_MS);
const operatorTimeout =
  Number.isSafeInteger(configured) && configured >= 1000 && configured <= 1_290_000;
const timeoutMs = operatorTimeout ? configured : 120_000;

function startupBudgetMs(requestBytes) {
  // Use the router's large and very-large payload tiers on the already-read wire bytes.
  // The router still has to answer within the ordinary window.
  if (operatorTimeout || requestBytes <= 250_000) return timeoutMs;
  return timeoutMs + (requestBytes > 750_000 ? 45_000 : 20_000);
}

// Deliberate, high-effort routes may emit a valid start well before their first
// output. Only that envelope unlocks the longer model-effort allowance.
// Heartbeats never reset either timer.
function firstOutputBudgetMs(body) {
  if (operatorTimeout) return timeoutMs;
  const suffix = /[-_](xhigh|high|max)$/i.exec(String(body?.model || ""));
  const effort = String(
    body?.reasoningEffortOverride ||
      suffix?.[1] ||
      body?.reasoning?.effort ||
      body?.reasoning_effort ||
      body?.output_config?.effort ||
      ""
  ).toLowerCase();
  if (["xhigh", "max"].includes(effort)) return 300_000;
  return effort === "high" ? 180_000 : timeoutMs;
}

function watchProgress(controller, firstBudget = timeoutMs, startupBudget = timeoutMs, routerQueueBudget = 0) {
  let cancelTimer;
  let error;
  let phase = "waiting for router response headers";
  let windowMs = timeoutMs;
  let remaining = windowMs;
  let waitingForStart = true;
  let startedAt;
  const requestStartedAt = performance.now();
  let headersAfterMs;
  let forwardStartupPings = false;

  function resume() {
    if (error || cancelTimer || controller.signal.aborted) return;
    startedAt = performance.now();
    cancelTimer = scheduleNetworkDeadline(remaining, () => {
      error = Object.assign(
        new Error(
          `Agent Bridge received no model progress for ${windowMs / 1000}s while ${phase}.` +
          (headersAfterMs === undefined ? "" : ` Router headers arrived after ${headersAfterMs}ms.`) +
          " Check the last completed step before retrying."
        ),
        { code: "agent_bridge_no_progress", statusCode: 504, retryable: false }
      );
      controller.abort(error);
    }, true);
  }
  function pause() {
    if (!cancelTimer) return;
    cancelTimer();
    cancelTimer = undefined;
    remaining = Math.max(0, remaining - (performance.now() - startedAt));
  }
  function progress() {
    pause();
    waitingForStart = false;
    forwardStartupPings = false;
    windowMs = timeoutMs;
    remaining = windowMs;
    phase = "waiting for the next model output";
    resume();
  }
  function extendTo(budget, creditRouterQueue = false) {
    if (budget <= windowMs) return;
    pause();
    // A slow local dispatch on a large native turn must not spend its prefill window.
    // A late header can gain at most the original router deadline, even after an event-loop stall.
    remaining = creditRouterQueue
      ? Math.max(0, Math.min(budget, routerQueueBudget + budget - headersAfterMs))
      : remaining + budget - windowMs;
    windowMs = budget;
    resume();
  }
  resume();
  return {
    pause,
    resume,
    progress,
    messageStarted(event) {
      if (!waitingForStart || event?.type !== "message_start") return;
      const envelope = event.message;
      if (
        envelope?.type !== "message" ||
        envelope.role !== "assistant" ||
        typeof envelope.id !== "string" ||
        !envelope.id ||
        !Array.isArray(envelope.content)
      )
        return;
      waitingForStart = false;
      if (firstBudget > timeoutMs) {
        phase = "waiting for the first output of the accepted high-effort request";
        extendTo(firstBudget);
      }
    },
    headersReceived(ok) {
      if (headersAfterMs !== undefined) return;
      headersAfterMs = Math.round(performance.now() - requestStartedAt);
      phase = "waiting for the first model output";
      if (ok && waitingForStart && startupBudget > timeoutMs) {
        forwardStartupPings = true;
        extendTo(startupBudget, routerQueueBudget > 0);
      }
    },
    get forwardStartupPings() {
      return forwardStartupPings;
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
    return Boolean(block?.name || block?.text || block?.thinking || block?.data || block?.content);
  }
  if (event?.type === "content_block_delta") {
    const d = event.delta;
    return Boolean(
      d?.text || d?.thinking || d?.partial_json || d?.signature || d?.citation || d?.content
    );
  }
  return (
    event?.type === "message_stop" ||
    event?.type === "error" ||
    (event?.type === "message_delta" && Boolean(event.delta?.stop_reason))
  );
}

module.exports = { timeoutMs, startupBudgetMs, firstOutputBudgetMs, watchProgress, isModelProgress };
