import assert from "node:assert/strict";
import test from "node:test";
import { estimateInputTokens } from "../../open-sse/utils/usageEstimation.ts";

// Reference counter: the original split/filter token estimate, applied to a piece of text.
function referenceText(text) {
  const cjk = text.match(/[\u3000-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}]/gu)?.length ?? 0;
  const tokens = text
    .replace(/[\u3000-\u9fff\uf900-\ufaff]/g, " ")
    .split(/(\s+|[^\w\s]|(?<=[a-z])(?=[A-Z]))/)
    .filter((t) => t && t.trim());
  return cjk + Math.ceil(tokens.length * 1.3);
}
test("the token estimate preserves existing counts across Unicode and code boundaries", () => {
  const alphabet = [
    "a",
    "b",
    "C",
    "D",
    "_",
    "0",
    " ",
    "\t",
    "\n",
    "\u00a0",
    "\ufeff",
    "\u2028",
    "\u205f",
    "\u3000",
    "\u9fff",
    "中",
    "豈",
    "𠀀",
    "𯨟",
    "😀",
    "\ud800",
    "\udc00",
    "ব",
    "।",
    ".",
    "-",
    "\0",
  ];
  for (const left of alphabet)
    for (const right of alphabet) {
      const content = [left, right, left, right].join("");
      // v3.8.55 (KEA-9197) meters a chat body from its prompt text: 4 framing tokens for the
      // message plus 3 reply-priming tokens around the text's own estimate.
      const chat = { messages: [{ role: "user", content }] };
      assert.equal(estimateInputTokens(chat), 4 + 3 + referenceText(content));
      // A body with no known prompt field still takes the whole-JSON estimate.
      const unknownShape = { payload: content };
      assert.equal(estimateInputTokens(unknownShape), referenceText(JSON.stringify(unknownShape)));
    }
});
