"use strict";

const { createHmac, randomBytes } = require("node:crypto");
const secret = randomBytes(32);
const interrupted = new Map();
const RETENTION_MS = 30_000;
const MAX_ENTRIES = 128;

// Claude Code may retry an interrupted SSE turn as a buffered request, changing
// only stream and its output cap. Scope the receipt to the same native session,
// child, credentials, endpoint, and mapped request. Never retain the prompt.
function prepare(body, wireStream, req, sourceModel) {
  const session = req.headers["x-claude-code-session-id"];
  const { stream, max_tokens: cap, ...rest } = body;
  if (!session || typeof stream !== "boolean" || !Number.isSafeInteger(cap) || cap <= 0)
    return { wire: JSON.stringify(wireStream === stream ? body : { ...body, stream: wireStream }) };

  // Put the transport options last so hashing the remaining serialized fields
  // never requires another full prompt serialization.
  const options = { stream: wireStream, max_tokens: cap };
  const wire = JSON.stringify({ ...rest, ...options });
  const end = wire.length - JSON.stringify(options).length + 1;
  const key = () =>
    createHmac("sha256", secret)
      .update(
        JSON.stringify([
          session,
          req.headers["x-claude-code-agent-id"],
          req.url,
          sourceModel,
          req.headers.authorization,
          req.headers["x-api-key"],
          req.headers["anthropic-version"],
          req.headers["anthropic-beta"],
        ])
      )
      .update(wire.slice(0, end))
      .digest("hex");

  if (stream)
    return {
      wire,
      remember(message, code = "agent_bridge_no_progress", statusCode = 504) {
        const id = key();
        interrupted.delete(id);
        if (interrupted.size >= MAX_ENTRIES) interrupted.delete(interrupted.keys().next().value);
        interrupted.set(id, {
          message,
          code,
          statusCode,
          cap,
          until: performance.now() + RETENTION_MS,
        });
      },
    };

  if (interrupted.size) {
    const now = performance.now();
    for (const [id, receipt] of interrupted) {
      if (receipt.until > now) break;
      interrupted.delete(id);
    }
    if (interrupted.size) {
      const id = key();
      const receipt = interrupted.get(id);
      if (receipt && cap <= receipt.cap) {
        interrupted.delete(id);
        throw Object.assign(new Error(receipt.message), {
          code: receipt.code,
          statusCode: receipt.statusCode,
          retryable: false,
        });
      }
    }
  }
  return { wire };
}

module.exports = { prepare };
