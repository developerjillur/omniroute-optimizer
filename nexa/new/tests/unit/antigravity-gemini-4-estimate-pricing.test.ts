import assert from "node:assert/strict";
import { test } from "node:test";
import { getPricingForModel } from "../../src/shared/constants/pricing.ts";
import { computeCostFromPricing } from "../../src/lib/usage/costCalculator.ts";

const families = [
  { id: "neon", input: 3, cached: 0.15, output: 15, extraHigh: true },
  { id: "carbon", input: 4, cached: 0.2, output: 20, extraHigh: false },
  { id: "hydrogen", input: 1.5, cached: 0.075, output: 7.5, extraHigh: true },
];

for (const { id, input, cached, output, extraHigh } of families) {
  test(`Antigravity ${id} budget estimates cover the base model and each supported effort`, () => {
    const suffixes = ["", "-low", "-medium", "-high"];
    if (extraHigh) suffixes.push("-xhigh");
    for (const provider of ["antigravity", "agy", "ag"]) {
      for (const suffix of suffixes) {
        const model = `gemini-4-${id}${suffix}`;
        const pricing = getPricingForModel(provider, model);
        assert.ok(pricing, `missing ${provider}/${model}`);
        assert.deepEqual(pricing, { input, cached, output, reasoning: output, cache_creation: input });
        // Half the prompt was cached. Thinking is already included in output tokens.
        const cost = computeCostFromPricing(
          pricing,
          { input: 1_000_000, cacheRead: 500_000, output: 50_000, reasoning: 20_000 },
          { provider, model }
        );
        assert.ok(Math.abs(cost - (0.5 * input + 0.5 * cached + 0.05 * output)) < 1e-10);
      }
    }
  });
}

test("unsupported Gemini effort IDs do not get a family estimate", () => {
  for (const model of ["gemini-4-carbon-xhigh", "gemini-4-neon-ultra", "gemini-4-unknown-high"]) {
    assert.equal(getPricingForModel("antigravity", model), null);
  }
});
