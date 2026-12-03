import assert from "node:assert/strict";
import test from "node:test";
import { estimateInputTokens } from "../../open-sse/utils/usageEstimation.ts";

function reference(body) {
  const text = JSON.stringify(body);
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
      const body = { messages: [{ role: "user", content: [left, right, left, right].join("") }] };
      assert.equal(estimateInputTokens(body), reference(body));
    }
});
