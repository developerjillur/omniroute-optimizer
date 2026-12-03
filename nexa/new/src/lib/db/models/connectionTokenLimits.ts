import { resolveProviderAlias } from "@omniroute/open-sse/services/providerAlias.ts";
import { getDbInstance } from "../core";
import { getModelCatalogCacheVersion } from "../readCache";
import { isSyncedAtFresh } from "./syncedCatalogFreshness";

type TokenLimits = { context: number | null; input: number | null; output: number | null };
type CachedLimits = { syncedAt: string; limits: TokenLimits | null };
const cache = new Map<string, CachedLimits>();
let cachedDb: ReturnType<typeof getDbInstance> | undefined;
let cacheVersion = -1;

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Only the selected account's fresh discovery is evidence of its wire limits. */
export function readConnectionTokenLimits(
  provider: string,
  model: string,
  connectionId?: string | null
): TokenLimits | null {
  if (!connectionId || !model) return null;
  try {
    const db = getDbInstance();
    const row = db
      .prepare(
        "SELECT provider, synced_models_at AS syncedAt FROM provider_connections WHERE id = ? AND is_active = 1"
      )
      .get(connectionId) as { provider: string; syncedAt: string | null } | undefined;
    if (
      !row?.syncedAt ||
      !isSyncedAtFresh(row.syncedAt) ||
      resolveProviderAlias(row.provider) !== resolveProviderAlias(provider)
    )
      return null;
    const version = getModelCatalogCacheVersion();
    if (cachedDb !== db || cacheVersion !== version) {
      cache.clear();
      cachedDb = db;
      cacheVersion = version;
    }
    const key = JSON.stringify([row.provider, connectionId, model]);
    const cached = cache.get(key);
    if (cached && cached.syncedAt === row.syncedAt) return cached.limits;
    const snapshot = db
      .prepare("SELECT value FROM key_value WHERE namespace = 'syncedAvailableModels' AND key = ?")
      .get(row.provider + ":" + connectionId) as { value: string } | undefined;
    const items = snapshot ? JSON.parse(snapshot.value) : [];
    const item = Array.isArray(items)
      ? items.find((entry) => entry && entry.id === model && entry.catalogOrigin !== "registry")
      : null;
    const limits = item
      ? {
          context: positive(item.contextWindow),
          input: positive(item.inputTokenLimit),
          output: positive(item.outputTokenLimit),
        }
      : null;
    // Keep only requested model bounds, never whole account catalogs.
    if (cache.size >= 128 && !cache.has(key)) cache.delete(cache.keys().next().value!);
    cache.set(key, { syncedAt: row.syncedAt, limits });
    return limits;
  } catch {
    return null;
  }
}

export function narrowerLimit(first: number | null, second: number | null | undefined) {
  if (second == null) return first;
  return first == null ? second : Math.min(first, second);
}
