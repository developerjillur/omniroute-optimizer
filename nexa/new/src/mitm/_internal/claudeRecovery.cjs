"use strict";
const { readFrames, MAX_FRAME } = require("./sseFrames.cjs");
const { isModelProgress } = require("./claudeProgress.cjs");

function isTranslatedMessage(agentId, url, body, sourceModel) {
  return (
    agentId === "claude-code" &&
    url.split("?")[0] === "/v1/messages" &&
    typeof body?.model === "string" &&
    Boolean(body.model.trim()) &&
    (sourceModel !== body.model || body.model.includes("/")) &&
    !/^(?:(?:cc|claude|anthropic)\/)?claude-[^/]+$/.test(body.model) &&
    Array.isArray(body.messages)
  );
}

// Parallel agents can share a session. Use only this child request for its checkpoint.
function recoveryFor(agentId, url, body, childId) {
  if (
    typeof childId !== "string" ||
    !identifier.test(childId) ||
    !isTranslatedMessage(agentId, url, body)
  )
    return null;
  return () => ({ agentId: childId, ...confirmedSteps(body.messages) });
}

const identifier = /^[A-Za-z0-9_-]{1,160}$/;

function confirmedSteps(messages) {
  const pending = new Map();
  let sawResults = false;
  let lastConfirmed;
  let lastFailure;
  for (const message of messages) {
    if (!Array.isArray(message?.content)) continue;
    if (message.role === "assistant" && sawResults) {
      pending.clear();
      sawResults = false;
    }
    for (const block of message.content) {
      if (!block) continue;
      if (message.role === "assistant" && block.type === "tool_use") {
        if (
          typeof block.name === "string" &&
          identifier.test(block.name) &&
          typeof block.id === "string" &&
          identifier.test(block.id)
        )
          pending.set(block.id, block.name);
      } else if (message.role === "user" && block.type === "tool_result") {
        sawResults = true;
        const name = pending.get(block.tool_use_id);
        if (!name) continue;
        const step = { tool: name, id: block.tool_use_id };
        if (block.is_error === true) lastFailure = step;
        else if (block.is_error === undefined || block.is_error === false) lastConfirmed = step;
        pending.delete(block.tool_use_id);
      }
    }
  }
  return { lastConfirmed, lastFailure };
}

function interruptBody(
  checkpoint,
  detail = "The routed model connection was interrupted.",
  type = "api_error"
) {
  const { agentId, lastConfirmed, lastFailure } = checkpoint();
  const confirmed = lastConfirmed
    ? `Last confirmed tool result: ${lastConfirmed.tool} (${lastConfirmed.id}).`
    : "No confirmed tool result in the supplied conversation.";
  const failed = lastFailure
    ? ` Most recent failed tool: ${lastFailure.tool} (${lastFailure.id}).`
    : "";
  return {
    type: "error",
    error: {
      type,
      message: `${detail} ${confirmed}${failed} Resume agent ${agentId} with SendMessage to continue its saved transcript. If the transcript is unavailable, use the existing work files as the checkpoint. Skip completed work and check any unconfirmed side effects before retrying.`,
    },
  };
}

function errorFrame(error) {
  return Buffer.from("event: error\ndata: " + JSON.stringify(error) + "\n\n");
}

function hasReplyBlock(block) {
  if (!block || typeof block.type !== "string") return false;
  switch (block.type) {
    case "text":
      return typeof block.text === "string" && /\S/.test(block.text);
    case "thinking":
      return typeof block.thinking === "string" && /\S/.test(block.thinking);
    case "compaction":
      return typeof block.content === "string" && /\S/.test(block.content);
    case "tool_use":
    case "server_tool_use":
    case "mcp_tool_use":
      return Boolean(block.id && block.name);
    default:
      return true; // Preserve opaque provider blocks, including redacted thinking.
  }
}

function carriesReply(event) {
  if (event?.type === "message_start") return event.message?.content?.some?.(hasReplyBlock);
  if (event?.type === "content_block_start") return hasReplyBlock(event.content_block);
  if (event?.type !== "content_block_delta") return false;
  const d = event.delta;
  return [d?.text, d?.thinking, d?.content].some(
    (value) => typeof value === "string" && /\S/.test(value)
  );
}

function incomplete(detail) {
  return Object.assign(new Error(detail), {
    code: "agent_bridge_incomplete_response",
    statusCode: 502,
    retryable: false,
  });
}

// Non-stream fallback cannot send a checkpoint once it has committed a partial
// JSON response. Validate the complete envelope before committing its headers.
async function readCompleteJson(response, watch) {
  const reader = response.body?.getReader();
  let bytes = 0;
  const parts = [];
  try {
    if (!reader) throw new Error("empty");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_FRAME) throw new RangeError("oversize");
      parts.push(value);
      if (value.byteLength) watch?.progress();
    }
    const buffer = Buffer.concat(parts, bytes);
    const message = JSON.parse(buffer.toString("utf8"));
    if (
      message?.type !== "message" ||
      message.role !== "assistant" ||
      !Array.isArray(message.content) ||
      typeof message.stop_reason !== "string" ||
      !message.stop_reason
    )
      throw new Error("incomplete message");
    if (message.stop_reason === "end_turn" && !message.content.some(hasReplyBlock))
      throw incomplete("The routed model ended its turn without returning content.");
    return buffer;
  } catch (error) {
    if (error?.code === "agent_bridge_incomplete_response") throw error;
    const message =
      error instanceof RangeError
        ? "The routed model response exceeded the buffered size limit."
        : "The routed model returned an interrupted JSON response.";
    throw Object.assign(new Error(message), {
      code: "agent_bridge_incomplete_response",
      statusCode: 502,
      retryable: false,
    });
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function framePayload(frame) {
  const data = frame
    .toString("utf8")
    .split(/\r?\n/)
    .filter((s) => s.startsWith("data:"))
    .map((s) => s.slice(5).trimStart())
    .join("\n");
  if (data && data !== "[DONE]") return JSON.parse(data);
}

async function* protectStream(
  reader,
  checkpoint,
  onFailure,
  watch,
  translated = Boolean(checkpoint)
) {
  let forwarded = false;
  let sentStartupPing = false;
  let sawReply = false;
  let stopReason;
  let detail = "The routed model connection was interrupted.";
  try {
    for await (const frame of readFrames(reader, !translated)) {
      const header = frame.subarray(0, 256).toString("utf8");
      const kind = /^event:[ \t]*([^\r\n ]+)/m.exec(header)?.[1];
      let event;
      if (
        !kind ||
        [
          "error",
          "message_start",
          "message_stop",
          "content_block_start",
          "content_block_delta",
          "message_delta",
        ].includes(kind)
      ) {
        try {
          event = framePayload(frame);
        } catch (error) {
          if (translated) throw error;
        }
      }
      if (event?.type === "message_start") watch?.messageStarted?.(event);
      if (watch && isModelProgress(event)) watch.progress();
      // A stream with only transport heartbeats can still return an HTTP error
      // and tell the SDK to suppress its automatic second attempt.
      if (
        watch &&
        !forwarded &&
        (kind === "ping" || event?.type === "ping" || (!kind && !event && /^[:\r\n]/.test(header)))
      ) {
        if (watch.forwardStartupPings) {
          sentStartupPing = true;
          yield frame;
        }
        continue;
      }
      if (translated) {
        if (!sawReply) sawReply = Boolean(carriesReply(event));
        if (event?.type === "message_delta" && event.delta?.stop_reason)
          stopReason = event.delta.stop_reason;
        // Special stops such as max_tokens or refusal can legitimately carry no content.
        if (
          !sawReply &&
          (stopReason === "end_turn" || (event?.type === "message_stop" && !stopReason))
        ) {
          detail = "The routed model ended its turn without returning content.";
          break;
        }
      }
      forwarded = true;
      if (checkpoint && (event?.type === "error" || kind === "error")) {
        const type = event?.error?.type;
        // Client and quota errors retain their recovery semantics.
        if (
          [
            "authentication_error",
            "permission_error",
            "invalid_request_error",
            "rate_limit_error",
          ].includes(type)
        ) {
          yield frame;
        } else {
          onFailure();
          yield errorFrame(interruptBody(checkpoint));
        }
        return;
      }
      yield frame;
      if (event?.type === "message_stop" || event?.type === "error") return;
    }
    if (!translated && (!sentStartupPing || forwarded)) return;
  } catch (error) {
    if (watch?.error) throw watch.error;
    if (!translated && (!sentStartupPing || forwarded)) throw error;
    // Keep the transport exception private; only disclose the confirmed step.
  }
  onFailure(detail, forwarded || sentStartupPing);
  if (!forwarded && !sentStartupPing && !checkpoint) throw incomplete(detail);
  const failure = checkpoint
    ? interruptBody(checkpoint, detail)
    : {
        type: "error",
        error: { type: "api_error", message: detail },
      };
  failure.error.code = "agent_bridge_incomplete_response";
  yield errorFrame(failure);
}

module.exports = {
  isTranslatedMessage,
  recoveryFor,
  interruptBody,
  errorFrame,
  protectStream,
  readCompleteJson,
};
