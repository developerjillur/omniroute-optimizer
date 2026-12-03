import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, after } from "node:test";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "agy-price-"));
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
const { getDbInstance, resetDbInstance } = await import("../../src/lib/db/core.ts");
const pricing = await import("../../src/lib/db/settings/pricing.ts");
after(() => resetDbInstance());

test("Gemini defaults respect mixed-case synced and user rates, with namespace-local resets", async () => {
  const model = "gemini-4-neon-high";
  const write = getDbInstance().prepare(
    "INSERT OR REPLACE INTO key_value (namespace, key, value) VALUES (?, 'agy', ?)"
  );
  write.run("pricing_synced", JSON.stringify({ "Gemini-4-Neon-High": { output: 12 } }));
  write.run("models_dev_pricing", JSON.stringify({ "GEMINI-4-NEON-HIGH": { cached: 0.09 } }));
  // Existing persisted rows can have any case, independently of which case the client uses.
  write.run("pricing", JSON.stringify({ "GeMiNi-4-NeOn-HiGh": { input: 2 }, "Other-Model": { input: 17 } }));
  const expected = { input: 2, output: 12, cached: 0.09, reasoning: 15, cache_creation: 3 };
  assert.deepEqual(await pricing.getPricingForModel("agy", model), expected);
  assert.equal((await pricing.getPricingWithSources()).sourceMap.agy[model], "user");
  assert.equal((await pricing.getPricingForModel("antigravity", model))?.input, 3);

  await pricing.updatePricing({ agy: { [model]: { input: 1 } } });
  assert.equal((await pricing.getPricingForModel("agy", model))?.input, 1);
  await pricing.updatePricing({ agy: { [model.toUpperCase()]: { input: 0.8 } } });
  assert.equal((await pricing.getPricingForModel("agy", model))?.input, 0.8);
  assert.equal((await pricing.getPricingForModel("agy", model))?.output, 12);
  const saved = getDbInstance()
    .prepare("SELECT value FROM key_value WHERE namespace = 'pricing' AND key = 'agy'")
    .get() as { value: string };
  assert.deepEqual(JSON.parse(saved.value), { [model]: { input: 0.8 }, "Other-Model": { input: 17 } });
  await pricing.resetPricing("agy", model);
  assert.equal((await pricing.getPricingForModel("agy", model))?.input, 3);
  assert.equal((await pricing.getPricingWithSources()).sourceMap.agy[model], "modelsDev");
  assert.equal((await pricing.getPricingForModel("agy", model))?.cached, 0.09);
  assert.equal((await pricing.getPricingForModel("agy", model))?.output, 12);
});
