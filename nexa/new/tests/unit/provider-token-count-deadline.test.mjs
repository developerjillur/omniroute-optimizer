import test from "node:test";
import assert from "node:assert/strict";
import { BaseExecutor } from "../../open-sse/executors/base.ts";
import { GlmExecutor } from "../../open-sse/executors/glm.ts";

test("provider token counts use an independent budget and honor shorter transport deadlines", () => {
  const executor = new BaseExecutor("claude", { format: "claude", timeoutMs: 600000 });
  const short = new BaseExecutor("claude", { format: "claude", timeoutMs: 500 });
  const glm = new GlmExecutor("glm");
  const previous = process.env.COUNT_TOKENS_TIMEOUT_MS;
  try {
    delete process.env.COUNT_TOKENS_TIMEOUT_MS;
    assert.equal(executor.getTimeoutMs(), 600000);
    assert.equal(executor.getCountTokensTimeoutMs(), 15000);
    assert.equal(short.getCountTokensTimeoutMs(), 500);
    assert.equal(glm.getCountTokensTimeoutMs(), 3000);
    process.env.COUNT_TOKENS_TIMEOUT_MS = "750";
    assert.equal(executor.getCountTokensTimeoutMs(), 750);
    assert.equal(glm.getCountTokensTimeoutMs(), 750);
    process.env.COUNT_TOKENS_TIMEOUT_MS = "invalid";
    assert.equal(executor.getCountTokensTimeoutMs(), 15000);
  } finally {
    if (previous === undefined) delete process.env.COUNT_TOKENS_TIMEOUT_MS;
    else process.env.COUNT_TOKENS_TIMEOUT_MS = previous;
  }
});
