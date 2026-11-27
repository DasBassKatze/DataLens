import test from "node:test";
import assert from "node:assert/strict";
import { parseIsolated } from "../server/parser-node.mjs";
test("File parser worker reads without main-thread execution", async () => {
  const r = await parseIsolated("inspect", {
    bytes: new TextEncoder().encode("a,b\n001,2"),
    name: "a.csv",
  });
  assert.equal(r.sheets[0].rows, 1);
});
test("File parser worker imports data", async () => {
  const r = await parseIsolated("import", {
    bytes: new TextEncoder().encode("a,b\n001,2"),
    kind: "csv",
    sheet: "Таблица",
  });
  assert.deepEqual(r.rows, [["001", "2"]]);
});
test("File parser worker exports only permitted formats", async () => {
  await assert.rejects(
    parseIsolated("export", {
      table: { headers: ["a"], rows: [["=1"]] },
      format: "../../etc/passwd",
    }),
    (e) => e.status === 400,
  );
});
test("File parser worker rejects unsupported task", async () =>
  await assert.rejects(parseIsolated("exec", { command: "id" })));
test("File parsing concurrency is bounded", async () => {
  const input = {
    bytes: new TextEncoder().encode("a,b\n001,2"),
    name: "a.csv",
  };
  const promises = [
    parseIsolated("inspect", input),
    parseIsolated("inspect", input),
    parseIsolated("inspect", input),
  ];
  const results = await Promise.allSettled(promises);
  assert.equal(
    results.filter((r) => r.status === "rejected" && r.reason.status === 503)
      .length,
    1,
  );
});
