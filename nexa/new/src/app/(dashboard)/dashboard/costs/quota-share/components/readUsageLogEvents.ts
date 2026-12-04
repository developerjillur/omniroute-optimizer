import type { ConsumptionEvent } from "@/lib/db/quotaConsumption";

function isConsumptionEvent(value: unknown): value is ConsumptionEvent {
  if (!value || typeof value !== "object") return false;
  return (
    "apiKeyId" in value && typeof value.apiKeyId === "string" &&
    "dimensionKey" in value && typeof value.dimensionKey === "string" &&
    "unit" in value && typeof value.unit === "string" &&
    "window" in value && typeof value.window === "string" &&
    "bucketIndex" in value && Number.isFinite(value.bucketIndex) &&
    "consumed" in value && Number.isFinite(value.consumed) &&
    "updatedAt" in value && Number.isFinite(value.updatedAt)
  );
}

export function readUsageLogEvents(events: unknown): ConsumptionEvent[] {
  return Array.isArray(events) ? events.filter(isConsumptionEvent) : [];
}
