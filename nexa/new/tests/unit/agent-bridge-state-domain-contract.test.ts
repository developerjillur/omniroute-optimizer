import assert from "node:assert/strict";
import test from "node:test";
import type { AgentBridgePageData as PageData } from "../../src/app/(dashboard)/dashboard/tools/agent-bridge/AgentBridgePageClient";
import type { MappingRow as TableRow } from "../../src/app/(dashboard)/dashboard/tools/agent-bridge/components/ModelMappingTable";
import type { AgentBridgePageData, MappingRow } from "../../src/app/(dashboard)/dashboard/tools/agent-bridge/types";
import { createNodeSqliteAdapter } from "../../src/lib/db/adapters/nodeSqliteAdapter";
import { thrownMessage } from "../../open-sse/utils/thrownMessage";

type Equal<A, B> = [A, B] extends [B, A] ? true : false;
type RequireTrue<T extends true> = T;
export type PageDataCompatibility = RequireTrue<Equal<PageData, AgentBridgePageData>>;
export type MappingCompatibility = RequireTrue<Equal<TableRow, MappingRow>>;

test("transactions carry the callback's argument tuple and return type", async () => {
  const db = await createNodeSqliteAdapter(":memory:");
  try {
    db.exec("CREATE TABLE counters (name TEXT, count INTEGER)");
    const write = db.transaction((name: string, count: number) => {
      db.prepare("INSERT INTO counters VALUES (?, ?)").run(name, count);
      return count;
    });
    const run: (name: string, count: number) => number = write;
    assert.equal(run("bridge", 3), 3);
    assert.equal(db.prepare<{ count: number }>("SELECT count FROM counters").get()?.count, 3);
  } finally {
    db.close();
  }
});

test("error messages retain provider text and leave primitive fallback to the caller", () => {
  assert.equal(thrownMessage(new Error("connection lost")), "connection lost");
  assert.equal(thrownMessage({ message: "quota" }), "quota");
  for (const value of [null, 17, "EOF", { message: 4 }]) {
    assert.equal(thrownMessage(value), undefined);
  }
});
