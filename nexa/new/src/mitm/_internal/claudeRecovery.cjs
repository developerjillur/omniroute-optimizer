"use strict";
const { isModelProgress } = require("./claudeProgress.cjs");

// The request is the checkpoint. Parallel agents may share the same Claude
// session ID, so never look up a sibling's tools by model or session.
function recoveryFor(agentId, url, body, childId) {
  if (
    agentId !== "claude-code" ||
    typeof childId !== "string" ||
    !identifier.test(childId) ||
    url.split("?")[0] !== "/v1/messages" ||
    !/^(?:agy|antigravity)\/gemini-4-(?:neon|carbon)(?:-[a-z0-9]+)*$/.test(
      body?.model,
    ) ||
    !Array.isArray(body.messages)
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
        else if (block.is_error === undefined || block.is_error === false)
          lastConfirmed = step;
        pending.delete(block.tool_use_id);
      }
    }
  }
  return { lastConfirmed, lastFailure };
}

function interruptBody(
  checkpoint,
  detail = "The routed model connection was interrupted.",
  type = "api_error",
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

// Keep partial events private until their blank-line delimiter. Otherwise a
// disconnect midway through tool JSON would corrupt the SDK's next error event.
// This bound applies to a single event; a long healthy response streams freely.
const MAX_FRAME = 32 * 1024 * 1024;

// Non-stream fallback cannot send a checkpoint once it has committed a partial
// JSON response. Validate the complete envelope before committing its headers.
async function readCompleteJson(response) {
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
    return buffer;
  } catch (error) {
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

async function* readFrames(reader, allowTrailing) {
  let parts = [];
  let bytes = 0;
  let lineBytes = 0;
  let lastByte = -1;

  function append(part) {
    if (part.length === 0) return;
    bytes += part.length;
    if (bytes > MAX_FRAME) throw new Error("oversize event");
    parts.push(part);
  }

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    let start = 0;
    let frameStart = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      if (end > start) {
        lineBytes += end - start;
        lastByte = chunk[end - 1];
      }
      if (lf < 0) break;
      if (lineBytes === 0 || (lineBytes === 1 && lastByte === 13)) {
        append(chunk.subarray(frameStart, lf + 1));
        const frame =
          parts.length === 1 ? parts[0] : Buffer.concat(parts, bytes);
        parts = [];
        bytes = 0;
        frameStart = lf + 1;
        yield frame;
      }
      lineBytes = 0;
      lastByte = -1;
      start = lf + 1;
    }
    append(chunk.subarray(frameStart));
  }
  // Preserve trailing bytes on ordinary pass-through. A reconnectable child
  // still requires a complete message_stop before accepting a successful end.
  if (allowTrailing && bytes)
    yield parts.length === 1 ? parts[0] : Buffer.concat(parts, bytes);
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

async function* protectStream(reader, checkpoint, onFailure, watch) {
  let forwarded = false;
  try {
    for await (const frame of readFrames(reader, !checkpoint)) {
      const header = frame.subarray(0, 256).toString("utf8");
      const kind = /^event:[ \t]*([^\r\n ]+)/m.exec(header)?.[1];
      let event;
      if (
        !kind ||
        [
          "error",
          "message_stop",
          "content_block_start",
          "content_block_delta",
          "message_delta",
        ].includes(kind)
      ) {
        try {
          event = framePayload(frame);
        } catch (error) {
          if (checkpoint) throw error;
        }
      }
      if (watch && isModelProgress(event)) watch.progress();
      // A stream with only transport heartbeats can still return an HTTP error
      // and tell the SDK to suppress its automatic second attempt.
      if (
        watch &&
        !forwarded &&
        (kind === "ping" ||
          event?.type === "ping" ||
          (!kind && !event && /^[:\r\n]/.test(header)))
      )
        continue;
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
    if (!checkpoint) return;
  } catch (error) {
    if (watch?.error) throw watch.error;
    if (!checkpoint) throw error;
    // Keep the transport exception private; only disclose the confirmed step.
  }
  onFailure();
  yield errorFrame(interruptBody(checkpoint));
}

module.exports = {
  recoveryFor,
  interruptBody,
  errorFrame,
  protectStream,
  readCompleteJson,
};
