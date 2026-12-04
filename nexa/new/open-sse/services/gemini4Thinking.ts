type Body = Record<string, unknown>;
function record(value: unknown): Body {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Body) : {};
}

/** Gemini 4 has levels, no numeric off switch. Keep provider defaults when no level is requested. */
export function gemini4ThinkingConfig(
  model: string,
  budget: number,
  body: Body
): { thinkingLevel?: string; includeThoughts?: boolean } | null {
  if (!/(?:^|\/)gemini-4(?:$|[-.])/i.test(model)) return null;
  const gc = record(body.generationConfig);
  const native = record(gc.thinkingConfig ?? gc.thinking_config);
  const explicitNative =
    native.thinkingLevel ?? native.thinking_level ?? body.thinkingLevel ?? body.thinking_level;
  const effort =
    explicitNative ??
    record(body.output_config).effort ??
    record(body.reasoning).effort ??
    body.reasoning_effort;
  const level = typeof effort === "string" ? effort.toLowerCase().trim() : "";
  const hydrogen = /(?:^|\/)gemini-4-hydrogen(?:$|-)/i.test(model);
  const argon = /(?:^|\/)gemini-4-argon(?:-(low|medium|high))?$/i.exec(model);
  const directArgon = argon && !/^(?:agy|antigravity)\//i.test(model);
  const requestedBudget = body.reasoning_budget ?? record(body.thinking).budget_tokens;
  const requestedOutput = body.max_tokens ?? body.max_completion_tokens;
  const lowestLevelRequested =
    level === "none" || requestedBudget === 0 || (budget <= 0 && requestedOutput === 1);
  const config: { thinkingLevel?: string; includeThoughts?: boolean } = {};
  if (typeof explicitNative === "string" && explicitNative.trim()) {
    config.thinkingLevel = explicitNative.trim();
  } else if (directArgon && lowestLevelRequested) {
    config.thinkingLevel = "low";
  } else if (["low", "medium", "high", "xhigh"].includes(level)) {
    // An explicit native level stays explicit, including an upstream-invalid request.
    config.thinkingLevel = level;
  } else if (level === "max" || level === "ultra") {
    config.thinkingLevel = hydrogen ? "xhigh" : "high";
  } else if (
    budget > 0 &&
    (typeof body.reasoning_budget === "number" ||
      typeof record(body.thinking).budget_tokens === "number")
  ) {
    config.thinkingLevel = budget <= 1024 ? "low" : budget <= 8192 ? "medium" : "high";
  } else if (argon?.[1] && !level && !lowestLevelRequested) {
    config.thinkingLevel = argon[1].toLowerCase();
  }
  const include =
    native.includeThoughts ??
    native.include_thoughts ??
    body.includeThoughts ??
    body.include_thoughts;
  if (typeof include === "boolean") config.includeThoughts = include;
  else if (argon && config.thinkingLevel && !lowestLevelRequested) config.includeThoughts = true;
  return config;
}
