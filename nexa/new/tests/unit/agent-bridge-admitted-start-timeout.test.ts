import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  admitChatRequest,
  ChatAdmissionController,
} from "../../src/shared/middleware/chatBodyAdmission.ts";
import { buildClientRawRequest } from "../../src/sse/handlers/chat/clientRawRequest.ts";
import { buildExecutorClientHeaders } from "../../open-sse/handlers/chatCore/executorClientHeaders.ts";
import { resolveFetchStartTimeout } from "../../open-sse/utils/fetchStartTimeoutPolicy.ts";

const markers = {
  "x-omniroute-source": "agent-bridge",
  "x-omniroute-agent": "claude-code",
};
for (const fixture of [
  {
    label: "small request with oversized length claim",
    bytes: 1024,
    length: "900000",
    ms: 110000,
  },
  { label: "medium request without a length", bytes: 300000, ms: 130000 },
  {
    label: "large request with its wire length",
    bytes: 1000000,
    measured: true,
    ms: 155000,
  },
  {
    label: "large gzip request with its wire length",
    bytes: 1000000,
    gzip: true,
    ms: 155000,
  },
  { label: "large chunked request", bytes: 1000000, chunked: true, ms: 155000 },
  { label: "large direct request", bytes: 1000000, direct: true, ms: 110000 },
]) {
  test(`admitted ${fixture.label} selects its streaming headers deadline`, async () => {
    const body = {
      model: "cc/claude-opus-5-5",
      stream: true,
      messages: [{ role: "user", content: "x".repeat(fixture.bytes) }],
    };
    const decoded = Buffer.from(JSON.stringify(body));
    const wire = fixture.gzip ? gzipSync(decoded) : decoded;
    const headers = new Headers({
      "content-type": "application/json",
      ...(!fixture.direct && markers),
    });
    if (fixture.gzip) {
      headers.set("content-encoding", "gzip");
      headers.set("content-length", String(wire.byteLength));
    }
    if (fixture.measured)
      headers.set("content-length", String(wire.byteLength));
    if (fixture.length) headers.set("content-length", fixture.length);
    if (fixture.chunked) headers.set("transfer-encoding", "chunked");

    const request = new Request("http://localhost/v1/messages", {
      method: "POST",
      headers,
      body: Uint8Array.from(wire).buffer,
    });
    const result = await admitChatRequest(request, {
      controller: new ChatAdmissionController(2),
      hardMaxBytes: 2000000,
      heapPressureCheck: () => false,
    });
    assert.equal(result.admit, true);
    if (!result.admit) return;
    try {
      const admitted = result.request;
      assert.equal(admitted.headers.get("content-encoding"), null);
      const raw = buildClientRawRequest(admitted, await admitted.json());
      const clientHeaders = buildExecutorClientHeaders(raw.headers);
      const input = {
        baseTimeoutMs: 600000,
        stream: true,
        clientHeaders,
        env: {},
      };
      assert.equal(resolveFetchStartTimeout(input).timeoutMs, fixture.ms);
      assert.equal(
        admitted.headers.get("content-length"),
        fixture.direct ? null : String(decoded.byteLength),
      );
      assert.equal(admitted.headers.has("transfer-encoding"), false);
      assert.equal(
        resolveFetchStartTimeout({ ...input, capMs: 65000 }).timeoutMs,
        65000,
      );
      assert.equal(
        resolveFetchStartTimeout({ ...input, stream: false }).timeoutMs,
        600000,
      );
    } finally {
      result.lease?.release();
    }
  });
}
