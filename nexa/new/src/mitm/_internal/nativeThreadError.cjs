"use strict";

// Message thread clients match these codes to choose between advancing the cursor
// and supplying full history. Only forward the fields used by that protocol.
const recoveryCodes = new Set([
  "thread_already_continued",
  "thread_not_found",
  "thread_unsupported_request",
]);

function nativeThreadErrorBody(payload) {
  const error = payload?.error;
  const code = error?.details?.error_code;
  if (payload?.type !== "error" || error?.type !== "invalid_request_error" ||
      typeof error.message !== "string" || !error.message || !recoveryCodes.has(code)) {
    return null;
  }
  return {
    type: "error",
    error: { type: "invalid_request_error", message: error.message, details: { error_code: code } },
    ...(typeof payload.request_id === "string" && /^req_[a-zA-Z0-9_-]{1,128}$/.test(payload.request_id)
      ? { request_id: payload.request_id } : {}),
  };
}

module.exports = { nativeThreadErrorBody };
