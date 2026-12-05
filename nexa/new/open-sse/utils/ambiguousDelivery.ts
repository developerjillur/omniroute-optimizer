import { markNoReplayResponse } from "./noReplayResponse.ts";

// Keep the native transport error and its cause intact for diagnostics. Only the
// local transport can establish this state; upstream error codes or text cannot.
const ambiguousErrors = new WeakSet<object>();
export const AMBIGUOUS_DELIVERY_CODE = "upstream_delivery_unconfirmed";
export const AMBIGUOUS_DELIVERY_MESSAGE =
  "The upstream connection closed before delivery could be confirmed. Check the previous request before starting a new one.";

export function markAmbiguousDelivery(error: unknown): Error {
  const failure =
    error instanceof Error ? error : new Error("Upstream transport failed", { cause: error });
  ambiguousErrors.add(failure);
  return failure;
}

export function isAmbiguousDelivery(error: unknown): boolean {
  for (let depth = 0; depth < 6 && typeof error === "object" && error !== null; depth++) {
    if (ambiguousErrors.has(error)) return true;
    try {
      error = Object.getOwnPropertyDescriptor(error, "cause")?.value;
    } catch {
      return false;
    }
  }
  return false;
}

// Called only on locally constructed error responses with mutable headers.
export function markAmbiguousDeliveryResponse(response: Response, error: unknown): void {
  if (!isAmbiguousDelivery(error)) return;
  response.headers.set("x-should-retry", "false");
  markNoReplayResponse(response);
}
