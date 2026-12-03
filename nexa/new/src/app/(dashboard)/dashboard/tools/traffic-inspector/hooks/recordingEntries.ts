import type { InterceptedRequest, WsEvent } from "@/mitm/inspector/types";

export function recordingEntries(event: WsEvent, open: Set<string>): InterceptedRequest[] {
  if (event.type === "clear") {
    open.clear();
    return [];
  }
  if (event.type === "snapshot") {
    // A reconnect can include the result of a request seen before the outage.
    const completed = event.data.filter((row) => row.status !== "in-flight" && open.has(row.id));
    open.clear();
    for (const row of event.data) {
      if (row.source === "agent-bridge" && row.status === "in-flight") open.add(row.id);
    }
    return completed;
  }
  const row = event.data;
  if (event.type === "new") {
    if (row.source === "agent-bridge" && row.status === "in-flight") open.add(row.id);
    else open.delete(row.id);
    return [row];
  }
  if (row.status !== "in-flight" && open.delete(row.id)) return [row];
  return [];
}
