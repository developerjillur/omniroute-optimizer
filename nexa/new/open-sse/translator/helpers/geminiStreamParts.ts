type GeminiCallState = { seenProviderCallIds?: Set<string> };

/** Gemini can resend a complete functionCall snapshot on its final frame. */
export function claimGeminiCallId(
  state: GeminiCallState,
  providerId: unknown,
  fallbackPrefix: string,
  index: number
): string | null {
  if (typeof providerId !== "string" || providerId.length === 0) {
    // Independent responses can arrive in the same millisecond on the same account.
    // Keep the name-nonce-index fallback convention used to pair a later tool result.
    return fallbackPrefix + "-" + crypto.randomUUID().replaceAll("-", "") + "-" + index;
  }
  const seen = (state.seenProviderCallIds ??= new Set());
  if (seen.has(providerId)) return null;
  seen.add(providerId);
  return providerId;
}

const promptBlockReasons = new Set([
  "SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "IMAGE_SAFETY",
  "MODEL_ARMOR",
  "JAILBREAK",
  "OTHER",
]);

export function hasGeminiPromptBlock(feedback: unknown): boolean {
  if (!feedback || typeof feedback !== "object" || !("blockReason" in feedback)) return false;
  return typeof feedback.blockReason === "string" && promptBlockReasons.has(feedback.blockReason);
}

export function getGeminiStreamError(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const error = value as Record<string, unknown>;
  const status =
    typeof error.code === "number" && error.code >= 400 && error.code <= 599
      ? error.code
      : error.status === "RESOURCE_EXHAUSTED"
        ? 429
        : 502;
  return {
    status,
    type: status === 429 ? "rate_limit_error" : "server_error",
    code:
      typeof error.status === "string" && error.status
        ? error.status
        : status === 429
          ? "rate_limit_exceeded"
          : "bad_gateway",
    message: typeof error.message === "string" ? error.message : "Gemini upstream failure",
  };
}

/** Only Google-native numeric code / status envelopes belong to this parser. */
export function getGeminiEnvelopeError(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const outer = payload as Record<string, unknown>;
  const response =
    outer.response && typeof outer.response === "object"
      ? (outer.response as Record<string, unknown>)
      : outer;
  const error = response.error ?? outer.error;
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  if (typeof record.code !== "number" && typeof record.status !== "string") return null;
  return getGeminiStreamError(record);
}

/** Normalize Google's status enum and numeric code for the shared public SSE error formatter. */
export function normalizeGeminiStreamErrorEnvelope(payload: unknown): unknown {
  const error = getGeminiEnvelopeError(payload);
  return error ? { error } : payload;
}
