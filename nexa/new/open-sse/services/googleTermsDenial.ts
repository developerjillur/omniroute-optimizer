export const GOOGLE_TERMS_MESSAGE =
  "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to Google.";

const denialText =
  /^(?:\[403\]:\s*)?(?:Antigravity upstream error \(403\):\s*)?This service has been disabled in this account for (?:a )?violation of (?:the )?Terms of Service\b/i;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function googleError(value: unknown): boolean {
  const root = record(value);
  const error = record(root?.error) ?? root;
  if (!error) return false;
  if (typeof error.message === "string" && denialText.test(error.message)) return true;
  return (
    Array.isArray(error.details) &&
    error.details.some((item: unknown) => {
      const detail = record(item);
      return detail?.reason === "TOS_VIOLATION" && detail.domain === "cloudcode-pa.googleapis.com";
    })
  );
}

export function isGoogleTermsDenial(provider: unknown, status: unknown, value: unknown): boolean {
  if ((provider !== "agy" && provider !== "antigravity") || Number(status) !== 403) return false;
  if (typeof value === "string") {
    const text = value.trim();
    if (denialText.test(text)) return true;
    if (!text.startsWith("{")) return false;
    try {
      value = JSON.parse(text);
    } catch {
      return false;
    }
  }
  return googleError(value) || googleError(record(value)?.upstream_details);
}
