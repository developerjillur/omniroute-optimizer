import assert from "node:assert/strict";
import test from "node:test";
import { FORMATS } from "../../open-sse/translator/formats.ts";
import {
  initState,
  translateResponse,
} from "../../open-sse/translator/index.ts";
import { translateNonStreamingResponse } from "../../open-sse/handlers/responseTranslator.ts";
import { createSSEStream } from "../../open-sse/utils/stream.ts";

const item = {
  type: "function_call",
  id: "fc_A",
  call_id: "call_A",
  name: "lookup",
  arguments: '{"q":"value"}',
};
for (const [reason, stop] of [
  ["max_output_tokens", "max_tokens"],
  ["content_filter", "refusal"],
]) {
  test(
    "Responses incomplete with a tool snapshot retains " + stop + " in Claude",
    () => {
      const response = {
        id: "resp_A",
        model: "local-gpt",
        object: "response",
        status: "incomplete",
        incomplete_details: { reason },
        output: [item],
        usage: { input_tokens: 3, output_tokens: 6 },
      };
      const state = initState(FORMATS.CLAUDE);
      const frames = [
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { ...item, arguments: "" },
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: "fc_A",
          output_index: 0,
          delta: item.arguments,
        },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.incomplete", response },
        null,
      ];
      const events = frames.flatMap((frame) =>
        translateResponse(
          FORMATS.OPENAI_RESPONSES,
          FORMATS.CLAUDE,
          frame,
          state,
        ),
      );
      assert.equal(
        events.find((e) => e.type === "message_delta").delta.stop_reason,
        stop,
      );
      const json = translateNonStreamingResponse(
        response,
        FORMATS.OPENAI_RESPONSES,
        FORMATS.CLAUDE,
      );
      assert.equal(json.stop_reason, stop);
      assert.equal(
        json.content.some((b) => b.type === "tool_use"),
        false,
      );
    },
  );
}

for (const fmt of [FORMATS.GEMINI, FORMATS.ANTIGRAVITY]) {
  test(
    fmt +
      " malformed function call reaches Claude as an error, retaining partial text",
    async () => {
      const wrap = (body) =>
        fmt === FORMATS.ANTIGRAVITY ? { response: body } : body;
      const frames = [
        wrap({
          candidates: [{ content: { parts: [{ text: "partial text" }] } }],
        }),
        wrap({ candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] }),
      ];
      const encoded = frames
        .map((e) => "data: " + JSON.stringify(e) + "\n\n")
        .join("");
      let failure;
      const output = await new Response(
        new Response(encoded).body.pipeThrough(
          createSSEStream({
            mode: "translate",
            sourceFormat: FORMATS.CLAUDE,
            targetFormat: fmt,
            model: "local-test",
            provider: "local",
            onFailure(e) {
              failure = e;
              return true;
            },
          }),
        ),
      ).text();
      assert.match(output, /partial text/);
      assert.match(output, /"type":"error"/);
      assert.doesNotMatch(output, /"type":"message_stop"/);
      assert.equal(failure?.status, 502);
      assert.throws(
        () =>
          translateNonStreamingResponse(
            wrap({
              candidates: [
                {
                  content: { parts: [{ text: "partial text" }] },
                  finishReason: "MALFORMED_FUNCTION_CALL",
                },
              ],
            }),
            fmt,
            FORMATS.CLAUDE,
          ),
        /malformed_function_call/i,
      );
    },
  );
}
