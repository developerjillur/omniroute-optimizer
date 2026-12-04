import { FORMATS } from "../formats.ts";
import { isClaudeServerWebSearchTool } from "./claudeServerWebSearch.ts";

type JsonRecord = Record<string, unknown>;
/** Encrypted advisor results are meaningful only to the originating Claude backend. */
export function readClaudeAdvisorResultText(content: unknown): string | null {
  if (!content || typeof content !== "object" || Array.isArray(content)) return null;
  const result = content as JsonRecord;
  return result.type === "advisor_result" && typeof result.text === "string" && result.text
    ? result.text
    : null;
}

export function isClaudeServerAdvisorTool(tool: unknown): tool is JsonRecord {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false;
  const record = tool as JsonRecord;
  return typeof record.type === "string" && /^advisor_\d{8}$/.test(record.type);
}

export function isClaudeDeferredToolPlaceholder(tool: unknown): tool is JsonRecord {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return false;
  const record = tool as JsonRecord;
  const schema = record.input_schema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return false;
  const inputSchema = schema as JsonRecord;
  const properties = inputSchema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return false;
  return (
    record.name === "DeferredToolPlaceholder" &&
    record.defer_loading === true &&
    record.description ===
      "Reserved placeholder that keeps deferred tool loading active; never call this tool." &&
    inputSchema.type === "object" &&
    Object.keys(properties).length === 0 &&
    (inputSchema.required === undefined ||
      (Array.isArray(inputSchema.required) && inputSchema.required.length === 0))
  );
}

export function unsupportedDeferredPlaceholderChoice(): Error {
  return Object.assign(
    new Error(
      "DeferredToolPlaceholder is a reserved native client sentinel, not an executable tool. Use ToolSearch or a loaded client tool."
    ),
    { statusCode: 400, errorType: "unsupported_feature" }
  );
}

export function unsupportedAdvisorChoice(): Error {
  return Object.assign(
    new Error(
      "The Anthropic server-side advisor tool is unavailable on this provider. Choose a client tool or route this request to Claude."
    ),
    { statusCode: 400, errorType: "unsupported_feature" }
  );
}

// These server tools require an Anthropic result-block protocol. The dated client
// tools below instead have provider-defined input schemas that are absent on the wire.
const hostedToolType = /^(?:web_fetch|code_execution|tool_search_tool_(?:bm25|regex))_\d{8}$/;
const predefinedClientType = /^(?:bash|computer|text_editor|memory)_\d{8}$/;

function unsupportedType(tool: JsonRecord): string | null {
  if (typeof tool.type !== "string") return null;
  if (hostedToolType.test(tool.type)) return tool.type;
  const schema = tool.input_schema;
  const hasSchema = schema && typeof schema === "object" && !Array.isArray(schema);
  return predefinedClientType.test(tool.type) && !hasSchema ? tool.type : null;
}

function unsupported(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400, errorType: "unsupported_feature" });
}

function projectHostedSearch(
  tools: JsonRecord[],
  search: JsonRecord,
  mode: unknown,
  forcedName: unknown,
  target: string | null,
  provider: unknown
): JsonRecord[] {
  const otherTools = () => tools.filter((tool) => tool !== search);
  if (mode === "none" || (typeof forcedName === "string" && forcedName !== search.name))
    return otherTools();
  const sole = tools.length === 1;
  const selected = forcedName === search.name;
  const gemini = target === FORMATS.GEMINI || target === FORMATS.ANTIGRAVITY;
  const responses = target === FORMATS.OPENAI_RESPONSES;
  if (!gemini && !responses) {
    if (!sole && !selected) return otherTools();
    throw unsupported(
      "This target has no native hosted web_search adapter. Use a native search route or a client-side search tool."
    );
  }
  if (gemini && (selected || (sole && mode === "any"))) {
    throw unsupported(
      "Gemini grounding cannot guarantee a required hosted web_search call. Use a native Claude route or allow automatic tool choice."
    );
  }
  if (gemini && !sole) return tools; // The Gemini request mapper already omits optional mixed grounding.
  // xAI maps exclusions to its native excluded_domains field. Standard
  // Responses supports an allowlist and user location, but no exclusion list.
  const xai = provider === "xai" || provider === "xai-oauth" || provider === "xao";
  const controls = gemini
    ? ["allowed_domains", "blocked_domains", "user_location", "max_uses"]
    : ["max_uses"];
  if (responses && !xai) controls.push("blocked_domains");
  const missing = controls.find(
    (key) => search[key] != null && (!Array.isArray(search[key]) || search[key].length > 0)
  );
  if (!missing) return tools;
  if (!sole && !selected) return otherTools();
  throw unsupported(
    `The selected provider cannot enforce web_search.${missing}. Use a native Claude route to retain the search restriction.`
  );
}

/** Preserve explicit choices when crossing formats. Ignore a capability only when the
 * choice excludes it, or when Claude's own sentinel policy makes it optional. */
export function prepareTranslatedClaudeTools<T extends { tools?: unknown; tool_choice?: unknown }>(
  body: T,
  targetFormat: string | null,
  provider?: unknown
): T {
  if (!Array.isArray(body.tools) || !body.tools.length) return body;
  const gemini = targetFormat === FORMATS.GEMINI || targetFormat === FORMATS.ANTIGRAVITY;
  const directGemini = targetFormat === FORMATS.GEMINI;
  const choice =
    body.tool_choice && typeof body.tool_choice === "object"
      ? (body.tool_choice as JsonRecord)
      : {};
  const mode = typeof body.tool_choice === "string" ? body.tool_choice : choice.type;
  const forcedName = mode === "tool" ? choice.name : undefined;
  let omittedSentinel: Error | null = null;
  let active = body.tools.filter((tool: unknown) => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return true;
    const record = tool as JsonRecord;
    const type = unsupportedType(record);
    if (type) {
      if (mode === "none" || (typeof forcedName === "string" && forcedName !== record.name))
        return false;
      throw unsupported(
        `The selected provider cannot execute Anthropic tool type ${type}. Route this request to Claude or supply a client function with its own input schema.`
      );
    }
    // The Claude→OpenAI leg already applies these checks after projecting its tool list.
    if (
      directGemini &&
      (isClaudeServerAdvisorTool(record) || isClaudeDeferredToolPlaceholder(record))
    ) {
      const error = isClaudeServerAdvisorTool(record)
        ? unsupportedAdvisorChoice()
        : unsupportedDeferredPlaceholderChoice();
      if (forcedName === record.name) throw error;
      omittedSentinel ??= error;
      return false;
    }
    return true;
  });
  if (omittedSentinel && mode === "any" && !active.length) throw omittedSentinel;
  const search = active.find(isClaudeServerWebSearchTool);
  if (search) {
    active = projectHostedSearch(active, search, mode, forcedName, targetFormat, provider);
  }
  if (
    gemini &&
    mode !== "none" &&
    choice.disable_parallel_tool_use === true &&
    active.some(
      (tool) =>
        tool &&
        typeof tool === "object" &&
        !isClaudeServerAdvisorTool(tool) &&
        !isClaudeDeferredToolPlaceholder(tool) &&
        !isClaudeServerWebSearchTool(tool)
    )
  ) {
    throw unsupported(
      "Gemini cannot enforce tool_choice.disable_parallel_tool_use for client tools. Route this request to a provider that supports a single tool call per turn, or allow parallel tool calls."
    );
  }
  if (active.length === body.tools.length) return body;
  if (active.length || mode !== "none") return { ...body, tools: active };
  const result = { ...body, tools: active };
  delete result.tool_choice;
  return result;
}
