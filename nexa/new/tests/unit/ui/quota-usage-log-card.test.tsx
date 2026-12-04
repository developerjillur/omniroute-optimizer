// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import UsageLogCard from "@/app/(dashboard)/dashboard/costs/quota-share/components/UsageLogCard";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openLog(payload: unknown) {
  const fetchLog = vi.fn().mockResolvedValue(Response.json(payload));
  vi.stubGlobal("fetch", fetchLog);
  render(<UsageLogCard poolId="local-pool" keyLabels={{ "local-key": "Dashboard key" }} />);
  expect(fetchLog).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "logTitle" }));
  expect(fetchLog).toHaveBeenCalledWith("/api/quota/pools/local-pool/log");
}

it.each([
  { payload: {} },
  { payload: { events: "wrong" } },
  { payload: { events: [null, { consumed: "3" }] } },
])("shows the empty state for $payload", async ({ payload }) => {
  openLog(payload);
  expect(await screen.findByText("logEmpty")).toBeTruthy();
  expect(screen.queryByText("loading")).toBeNull();
});

it("keeps the valid row visible when the response also contains malformed rows", async () => {
  const row = {
    apiKeyId: "local-key", dimensionKey: "local-pool:tokens:daily", bucketIndex: 4,
    updatedAt: 1700000000000, consumed: 3.7, unit: "tokens", window: "daily",
  };
  openLog({ events: [{ ...row, consumed: null }, row, null] });
  expect(await screen.findByText("Dashboard key")).toBeTruthy();
  expect(screen.getByText("tokens")).toBeTruthy();
  expect(screen.getByText("4 daily")).toBeTruthy();
  expect(screen.queryByText("logEmpty")).toBeNull();
});
