// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useAgentBridgeState } from "../../../src/app/(dashboard)/dashboard/tools/agent-bridge/hooks/useAgentBridgeState";
import { normalizeAgentBridgeState } from "../../../src/app/(dashboard)/dashboard/tools/agent-bridge/normalizeState";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("allows a slow poll to finish, permits manual refresh to supersede it, and cancels on unmount", async () => {
  vi.useFakeTimers();
  const queue: { signal: AbortSignal; finish: (count: number) => void }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          queue.push({
            signal,
            finish: (count) =>
              resolve({
                ok: true,
                json: async () => ({ server: { running: true, interceptedCount: count } }),
              }),
          });
        })
    )
  );
  const { result, unmount } = renderHook(() =>
    useAgentBridgeState({ initialData: normalizeAgentBridgeState({}), pollingInterval: 5000 })
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10001);
  });
  expect(queue).toHaveLength(1);
  expect(queue[0].signal.aborted).toBe(false);
  await act(async () => {
    queue[0].finish(10);
  });
  expect(result.current.data.serverState.interceptedCount).toBe(10);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  await act(async () => {
    void result.current.refresh();
  });
  expect(queue).toHaveLength(3);
  expect(queue[1].signal.aborted).toBe(true);
  await act(async () => {
    queue[2].finish(12);
    queue[1].finish(11);
  });
  expect(result.current.data.serverState.interceptedCount).toBe(12);
  expect(result.current.loading).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  unmount();
  expect(queue[3].signal.aborted).toBe(true);
});

it("releases a timed-out poll so the following poll can recover", async () => {
  vi.useFakeTimers();
  const deadline = new AbortController();
  const clock = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  try {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, { signal }: { signal: AbortSignal }) => {
        attempts += 1;
        if (attempts === 1)
          return new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(new Error("timed out")))
          );
        return { ok: true, json: async () => ({ server: { running: true } }) };
      })
    );
    const { result } = renderHook(() =>
      useAgentBridgeState({ initialData: normalizeAgentBridgeState({}), pollingInterval: 5000 })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      deadline.abort();
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("timed out");
    clock.mockReturnValue(new AbortController().signal);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(attempts).toBe(2);
    expect(result.current.data.serverState.running).toBe(true);
    expect(result.current.error).toBeNull();
  } finally {
    clock.mockRestore();
  }
});

it("pauses automatic requests in hidden tabs, resumes once visible and refreshes manual diagnostics", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return { ok: true, json: async () => ({ server: { running: true } }) };
      })
    );
    const { result, unmount } = renderHook(() =>
      useAgentBridgeState({
        initialData: normalizeAgentBridgeState({}),
        pollingInterval: 5000,
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(urls).toHaveLength(0);
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(urls).toEqual(["/api/tools/agent-bridge/state"]);
    await act(async () => {
      await result.current.refresh();
    });
    expect(urls[1]).toBe("/api/tools/agent-bridge/state?refresh=1");
    unmount();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(urls).toHaveLength(2);
  } finally {
    visibility.mockRestore();
  }
});
