import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  getModelTargetFormat,
  getModelsByProviderId,
  supportsClaudeMaxEffort,
  supportsXHighEffort,
} from "../../open-sse/config/providerModels.ts";
import {
  getClaudeCodeDefaultModels,
  getUnsupportedParams,
} from "../../open-sse/config/providerRegistry.ts";
import { modelHasNativeContext1m } from "../../open-sse/config/claudeCodeCompatibleIdentity.ts";
import { modelSupportsContext1mBeta } from "../../open-sse/config/context1m.ts";
import { normalizeClaudeAdaptiveThinking } from "../../open-sse/services/claudeAdaptiveThinking.ts";
import { getNextFamilyFallback } from "../../open-sse/services/modelFamilyFallback.ts";
import { KNOWN_MODEL_PRICING, getModelPricing } from "../../open-sse/services/providerCostData.ts";
import { shouldRequestClaudeFastMode } from "../../src/lib/providers/claudeFastMode.ts";
import { getStaticModelsForProvider } from "../../src/lib/providers/staticModels.ts";
import { getDefaultPricing } from "../../src/shared/constants/pricing.ts";
import {
  getModelSpec,
  normalizeForcedToolChoiceForModel,
  normalizeThinkingForModel,
} from "../../src/shared/constants/modelSpecs.ts";

const require = createRequire(import.meta.url);
const bridge = require("../../src/mitm/_internal/claudeModels.cjs");
const routing = require("../../src/mitm/_internal/standaloneRouting.cjs");
const aliasConfigShim = require("../../src/mitm/_internal/aliasConfig.cjs");

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// Anthropic released both models on 2026-12-21 (platform.claude.com, models overview and pricing).
const MODELS = [
  {
    id: "claude-opus-5-6",
    dot: "claude-opus-5.6",
    bedrock: "anthropic.claude-opus-5-6",
    name: "Claude Opus 5.6",
    previous: "claude-opus-5-5",
    price: { input: 4, output: 20, cached: 0.2, reasoning: 20, cache_creation: 5, write1h: 8 },
  },
  {
    id: "claude-sonnet-5-6",
    dot: "claude-sonnet-5.6",
    bedrock: "anthropic.claude-sonnet-5-6",
    name: "Claude Sonnet 5.6",
    previous: "claude-sonnet-5-5",
    price: { input: 2, output: 10, cached: 0.1, reasoning: 10, cache_creation: 2.5, write1h: 4 },
  },
] as const;

function resolveBridge(model: string, mappings: Record<string, unknown> = {}) {
  return routing.resolveMappedOverride(model, "claude-code", {
    fs: { existsSync: () => false },
    dbFile: "/unused",
    getSqliteDb: () => ({ prepare: () => ({ get: () => ({ value: JSON.stringify(mappings) }) }) }),
    aliasConfigShim,
  });
}

for (const model of MODELS) {
  test(`${model.name} is routed by Agent Bridge without a saved source mapping`, () => {
    for (const prefix of ["", "cc/", "claude/"]) {
      assert.deepEqual(
        bridge.resolveClaudeMapping(prefix + model.id, {}),
        { model: `cc/${model.id}` },
        `${prefix}${model.id} must resolve to the native route`
      );
      assert.deepEqual(resolveBridge(prefix + model.id), { model: `cc/${model.id}` });
    }
    assert.deepEqual(
      resolveBridge(model.id, { [model.id]: { model: "cx/gpt-6.1-sol" } }),
      { model: "cx/gpt-6.1-sol" },
      "a saved source mapping still wins over the derived default"
    );
  });

  test(`${model.name} is registered on the surfaces Anthropic documents`, () => {
    for (const [providerId, modelId] of [
      ["anthropic", model.id],
      ["claude", model.id],
      ["bedrock", model.bedrock],
      ["vertex", model.id],
      ["vertex-partner", model.id],
    ] as const) {
      const entry = getModelsByProviderId(providerId).find((item) => item.id === modelId);
      assert.ok(entry, `${providerId} must expose ${modelId}`);
      if (providerId === "vertex" || providerId === "vertex-partner") {
        assert.equal(entry.targetFormat, "claude", `${providerId} wire format`);
      } else {
        assert.equal(entry.contextLength, 1_000_000, `${providerId} context window`);
        assert.equal(entry.maxOutputTokens, 128_000, `${providerId} max output`);
        assert.deepEqual(entry.supportedThinkingEfforts, EFFORTS, `${providerId} effort levels`);
      }
    }
    assert.equal(getModelTargetFormat("vertex", model.id), "claude");
    assert.equal(getModelTargetFormat("vertex-partner", model.id), "claude");

    for (const providerId of ["claude-web", "github", "ghe-copilot", "kiro", "cursor"]) {
      const ids = new Set(getModelsByProviderId(providerId).map((item) => item.id));
      assert.equal(ids.has(model.id), false, `${providerId} availability is not verified`);
    }

    assert.ok(
      getStaticModelsForProvider("claude")?.some((item) => item.id === model.id),
      `Claude OAuth static discovery must expose ${model.name}`
    );
    assert.equal(
      getNextFamilyFallback(`claude/${model.id}`, new Set([`claude/${model.id}`])),
      null,
      "an explicit native Claude model must not silently downgrade"
    );
  });

  test(`${model.name} has native 1M context and always-on adaptive thinking`, () => {
    assert.equal(modelHasNativeContext1m(model.id), true);
    assert.equal(modelHasNativeContext1m(model.bedrock), true);
    assert.equal(modelHasNativeContext1m(model.dot), true);
    assert.equal(modelSupportsContext1mBeta(model.id), false);

    const spec = getModelSpec(model.id);
    assert.ok(spec, `${model.id} needs its own spec`);
    assert.notEqual(spec, getModelSpec(model.previous), "must not inherit the previous spec");
    assert.equal(spec?.contextWindow, 1_000_000);
    assert.equal(spec?.maxOutputTokens, 128_000);
    assert.equal(spec?.supportsThinking, true);
    assert.equal(spec?.supportsTools, true);
    assert.equal(spec?.supportsVision, true);
    assert.equal(spec?.adaptiveThinkingOnly, true);
    assert.equal(spec?.rejectsThinkingDisabled, true);
    assert.equal(spec?.rejectsForcedToolChoice, true);
    assert.equal(spec?.defaultReasoningEffort, "medium");

    assert.equal(getModelSpec(`global.${model.bedrock}`), spec);
    assert.equal(getModelSpec(model.dot), spec, "dot notation must reach the same spec");
    assert.equal(supportsXHighEffort("claude", model.id), true);
    assert.equal(supportsClaudeMaxEffort(model.id), true);
  });

  test(`${model.name} drops disabled thinking, manual budgets, forced tools and sampling`, () => {
    const withoutDisabled = normalizeThinkingForModel(
      { model: model.id, thinking: { type: "disabled" }, output_config: { effort: "low" } },
      model.id
    );
    assert.equal("thinking" in withoutDisabled, false);
    assert.deepEqual(withoutDisabled.output_config, { effort: "low" });

    const adaptive = normalizeClaudeAdaptiveThinking(
      { model: model.id, thinking: { type: "enabled", budget_tokens: 64_000 } },
      model.id
    );
    assert.deepEqual(adaptive.thinking, { type: "adaptive" });

    const tools = [{ name: "read_file", input_schema: { type: "object" } }];
    for (const toolChoice of ["required", { type: "any" }, { type: "tool", name: "read_file" }]) {
      const result = normalizeForcedToolChoiceForModel(
        { model: model.id, tools, tool_choice: toolChoice },
        model.id
      );
      assert.equal("tool_choice" in result, false);
      assert.equal(result.tools, tools);
    }

    for (const [providerId, modelId] of [
      ["anthropic", model.id],
      ["claude", model.id],
      ["bedrock", model.bedrock],
    ] as const) {
      const unsupported = getUnsupportedParams(providerId, modelId);
      for (const param of ["temperature", "top_p", "top_k"]) {
        assert.ok(unsupported.includes(param), `${providerId}/${modelId} must strip ${param}`);
      }
    }
  });

  test(`${model.name} pricing matches Anthropic's published rates`, () => {
    for (const providerId of ["anthropic", "cc"] as const) {
      const price = getDefaultPricing()[providerId][model.id];
      assert.ok(price, `${providerId} needs a price for ${model.id}`);
      assert.equal(price.input, model.price.input, `${providerId} input`);
      assert.equal(price.output, model.price.output, `${providerId} output`);
      assert.equal(price.cached, model.price.cached, `${providerId} cache read`);
      assert.equal(price.reasoning, model.price.reasoning, `${providerId} reasoning`);
      assert.equal(price.cache_creation, model.price.cache_creation, `${providerId} cache write`);
      assert.equal(price.cache_creation_5m, model.price.cache_creation, `${providerId} 5m write`);
      assert.equal(price.cache_creation_1h, model.price.write1h, `${providerId} 1h write`);
    }
    // The generic table is what a provider without its own price row (Vertex) falls back to.
    assert.deepEqual(KNOWN_MODEL_PRICING[model.id], {
      inputCostPer1M: model.price.input,
      outputCostPer1M: model.price.output,
      isFree: false,
    });
    assert.deepEqual(getModelPricing("anthropic", model.id), {
      inputCostPer1M: model.price.input,
      outputCostPer1M: model.price.output,
      isFree: false,
      isEstimated: false,
    });
  });

  test(`${model.name} is sent Fast Mode only when the owner turns the toggle on`, () => {
    // The toggle is off by default. Anthropic's Fast Mode table for the Claude API lists
    // Opus 5.5 and Opus 5, and an unavailable `speed: "fast"` is an error on Opus 5.6.
    assert.equal(shouldRequestClaudeFastMode({}, model.id), false);
    assert.equal(
      shouldRequestClaudeFastMode({ claudeFastMode: { enabled: false } }, model.id),
      false
    );
    if (model.id.startsWith("claude-sonnet")) {
      assert.equal(
        shouldRequestClaudeFastMode({ claudeFastMode: { enabled: true } }, model.id),
        false,
        "Sonnet 5.6 has no Fast Mode"
      );
    }
    assert.equal(
      shouldRequestClaudeFastMode(
        { claudeFastMode: { enabled: true, supportedModels: [model.id] } },
        model.id
      ),
      true
    );
  });
}

test("Claude Code defaults follow the newest registered Opus and Sonnet", () => {
  assert.deepEqual(getClaudeCodeDefaultModels(), {
    fable: "claude-fable-5-2",
    opus: "claude-opus-5-6",
    sonnet: "claude-sonnet-5-6",
    haiku: "claude-haiku-5-5",
  });
  assert.deepEqual(bridge.selectClaudeFamilyModels(bridge.catalog), {
    fable: "claude-fable-5-2",
    opus: "claude-opus-5-6",
    sonnet: "claude-sonnet-5-6",
    haiku: "claude-haiku-5-5",
  });
});

test("an unknown Claude model is still refused by name", () => {
  assert.equal(bridge.resolveClaudeMapping("claude-opus-5-7", {}), null);
  assert.match(
    bridge.unmappedClaudeModelError("claude-opus-5-7").error.message,
    /"claude-opus-5-7" is not mapped in Agent Bridge/
  );
});
