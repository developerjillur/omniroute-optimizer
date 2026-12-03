// Bounded per-image token budget used in place of measuring the raw base64
// payload as text. In line with the owner's PoC (~1052 total for prompt +
// 1 image) and litellm's calculate_img_tokens() default-count fast-path —
// see #8368 research notes.
export const IMAGE_TOKEN_ESTIMATE = 1200;

// #10840: same budget, deliberately. The Gemini `inlineData` matcher does not
// inspect media type, so a base64 PDF arriving in that shape is ALREADY measured
// at IMAGE_TOKEN_ESTIMATE today. Reusing it makes the OpenAI `file` and Claude
// `document` shapes agree with the estimate the same document already receives,
// rather than introducing a second constant with no grounding in this repo.
export const DOCUMENT_TOKEN_ESTIMATE = IMAGE_TOKEN_ESTIMATE;

// Matches inline base64 data URLs, e.g. "data:image/png;base64,AAAA...".
// Deliberately scoped to `data:image/...;base64,` so remote (http/https)
// URLs and generic long base64 text strings stay on the text-estimation path.
const INLINE_BASE64_IMAGE_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,/;

function isInlineBase64ImageUrl(value: unknown): boolean {
  return typeof value === "string" && INLINE_BASE64_IMAGE_RE.test(value);
}

// OpenAI chat.completions: { type: 'image_url', image_url: { url: 'data:...' } | 'data:...' }
function matchesOpenAIImageUrlShape(node: Record<string, unknown>): boolean {
  const imageUrl = node.image_url;
  if (isInlineBase64ImageUrl(imageUrl)) return true;
  return (
    !!imageUrl &&
    typeof imageUrl === "object" &&
    isInlineBase64ImageUrl((imageUrl as Record<string, unknown>).url)
  );
}

// AI SDK: { type: 'image', image: 'data:...' } (also covers Responses API's
// { type: 'input_image', image_url: 'data:...' } via matchesOpenAIImageUrlShape above).
function matchesAiSdkImageShape(node: Record<string, unknown>): boolean {
  return node.type === "image" && isInlineBase64ImageUrl(node.image);
}

// Claude: { type: 'image', source: { type: 'base64', data: '...' } }
function matchesClaudeSourceShape(node: Record<string, unknown>): boolean {
  if (node.type !== "image") return false;
  const source = node.source;
  if (!source || typeof source !== "object") return false;
  const src = source as Record<string, unknown>;
  return src.type === "base64" && typeof src.data === "string";
}

// Gemini: { inlineData: { data: '...' } } | { inline_data: { data: '...' } }
function matchesGeminiInlineDataShape(node: Record<string, unknown>): boolean {
  const inlineData = node.inlineData ?? node.inline_data;
  if (!inlineData || typeof inlineData !== "object") return false;
  return typeof (inlineData as Record<string, unknown>).data === "string";
}

// Any inline base64 data URL, regardless of media type — file parts legitimately
// carry application/pdf, text/csv, and so on.
const INLINE_BASE64_DATA_RE = /^data:[^;,]+;base64,/;

function isInlineBase64DataUrl(value: unknown): boolean {
  return typeof value === "string" && INLINE_BASE64_DATA_RE.test(value);
}

// OpenAI chat.completions: { type: 'file', file: { file_data | data: 'data:...;base64,...' } }
// Responses API:          { type: 'input_file', file_data: 'data:...;base64,...' }
// Shapes mirror services/ccOpenAiMediaBlocks.ts::convertOpenAiMediaBlock.
function matchesOpenAIFileShape(node: Record<string, unknown>): boolean {
  if (node.type === "input_file") return isInlineBase64DataUrl(node.file_data);
  if (node.type !== "file") return false;
  const file = node.file;
  if (!file || typeof file !== "object") return false;
  const f = file as Record<string, unknown>;
  return isInlineBase64DataUrl(f.file_data) || isInlineBase64DataUrl(f.data);
}

// Claude: { type: 'document', source: { type: 'base64', data: '...' } }
function matchesClaudeDocumentShape(node: Record<string, unknown>): boolean {
  if (node.type !== "document") return false;
  const source = node.source;
  if (!source || typeof source !== "object") return false;
  const src = source as Record<string, unknown>;
  return src.type === "base64" && typeof src.data === "string";
}

/**
 * Detect inline-base64 *document* blocks (#10840). Deliberately separate from
 * {@link isInlineBase64ImageBlock}: that predicate also drives
 * pruneOlderInlineImages, and dropping a user's attached PDF is not the same
 * decision as dropping an old screenshot. This one only feeds token estimation.
 */
export function isInlineBase64DocumentBlock(node: Record<string, unknown>): boolean {
  return matchesOpenAIFileShape(node) || matchesClaudeDocumentShape(node);
}

/** Binary audio/video is not millions of text tokens of base64 encoding. */
export function isInlineAudioVideoBlock(node: Record<string, unknown>): boolean {
  const audio = node.input_audio;
  if (node.type === "input_audio" && audio && typeof audio === "object") {
    return typeof (audio as Record<string, unknown>).data === "string";
  }
  const carrier = node.video_url ?? node.input_video ?? node.audio_url;
  const url =
    typeof carrier === "string"
      ? carrier
      : carrier && typeof carrier === "object"
        ? (carrier as Record<string, unknown>).url
        : null;
  return typeof url === "string" && /^data:(?:audio|video)\/[a-z0-9.+-]{1,64};base64,/i.test(url);
}

/**
 * Detect the 5 documented inline-base64 image content-block shapes (see the
 * shape-specific matchers above).
 */
export function isInlineBase64ImageBlock(node: Record<string, unknown>): boolean {
  return (
    matchesOpenAIImageUrlShape(node) ||
    matchesAiSdkImageShape(node) ||
    matchesClaudeSourceShape(node) ||
    matchesGeminiInlineDataShape(node)
  );
}
