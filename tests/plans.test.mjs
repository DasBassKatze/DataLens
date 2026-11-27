import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPlan,
  modelSchema,
  makePlannerPayload,
  numberValue,
} from "../server/plans.mjs";
const table = () => ({
  headers: ["SKU", "size", "brand"],
  rows: [
    ["001", "280", "A"],
    ["002", "100", "B"],
    ["002", "", "B"],
    ["003", "bad", " C  D "],
  ],
  rowIds: ["a", "b", "c", "d"],
});
for (const [direction, expected] of [
  ["asc", ["100", "280", "", "bad"]],
  ["desc", ["280", "100", "", "bad"]],
])
  test("Numeric sort " + direction, () => {
    const t = table();
    assert.deepEqual(
      applyPlan(t, {
        operations: [{ op: "sort", column: "size", direction, numeric: true }],
      }).table.rows.map((r) => r[1]),
      expected,
    );
    assert.equal(t.rows[0][1], "280");
  });
for (const [mode, value, count] of [
  ["equals", "002", 2],
  ["contains", "00", 4],
  ["gte", "002", 3],
  ["lte", "002", 3],
])
  test("Filter " + mode, () =>
    assert.equal(
      applyPlan(table(), {
        operations: [{ op: "filter", column: "SKU", mode, value }],
      }).table.rows.length,
      count,
    ),
  );
test("Update matches exact key and accurate diff", () => {
  const r = applyPlan(table(), {
    operations: [
      {
        op: "update",
        column: "size",
        where: { column: "SKU", equals: "002" },
        value: "320",
      },
    ],
  });
  assert.equal(r.diff.changed_cells, 2);
  assert.equal(r.table.rows[0][1], "280");
  assert.equal(r.table.rows[1][1], "320");
});
test("Append preserves columns and empty missing cells", () => {
  const r = applyPlan(table(), {
    operations: [{ op: "append", rows: [{ SKU: "009" }] }],
  });
  assert.deepEqual(r.table.rows.at(-1), ["009", "", ""]);
  assert.equal(r.diff.added, 1);
});
test("Add column and normalize followed by deduplication", () => {
  const r = applyPlan(table(), {
    operations: [
      { op: "add_column", column: "new", value: "x" },
      { op: "normalize", column: "brand" },
      { op: "deduplicate", column: "SKU" },
    ],
  });
  assert.equal(r.table.rows.length, 3);
  assert.equal(r.table.rows[2][2], "C D");
  assert.equal(r.diff.removed, 1);
  assert.deepEqual(r.diff.added_columns, ["new"]);
});
test("Stable row identities survive sorting", () => {
  const r = applyPlan(table(), {
    operations: [
      { op: "sort", column: "SKU", direction: "desc", numeric: false },
    ],
  });
  assert.equal(r.diff.changed_cells, 0);
  assert.ok(r.diff.moved > 0);
});
for (const [name, operations] of [
  ["SQL", [{ op: "sql", query: "DROP TABLE users" }]],
  ["shell", [{ op: "exec", command: "id" }]],
  [
    "extra fields",
    [{ op: "normalize", column: "SKU", internet_allowed: true }],
  ],
  ["unknown column", [{ op: "normalize", column: "missing" }]],
  ["duplicate column", [{ op: "add_column", column: "SKU", value: "x" }]],
  ["prototype column", [{ op: "add_column", column: "__proto__", value: "x" }]],
  ["nested append", [{ op: "append", rows: [{ SKU: { x: 1 } }] }]],
  ["unknown append", [{ op: "append", rows: [{ missing: "x" }] }]],
  [
    "invalid direction",
    [{ op: "sort", column: "SKU", direction: "exec", numeric: true }],
  ],
  [
    "invalid filter",
    [{ op: "filter", column: "size", mode: "gte", value: "notnumber" }],
  ],
  ["missing where", [{ op: "update", column: "size", value: "1" }]],
  ["regex", [{ op: "filter", column: "SKU", mode: "regex", value: "(a+)+$" }]],
  ["empty", []],
  ["many", Array(6).fill({ op: "normalize", column: "SKU" })],
])
  test("Reject plan " + name, () =>
    assert.throws(() => applyPlan(table(), { operations })),
  );
for (const field of ["internet_allowed", "code", "sql", "system", "tool_calls"])
  test("Model cannot add " + field, () =>
    assert.equal(
      modelSchema.safeParse({ message: "x", operations: [], [field]: true })
        .success,
      false,
    ),
  );
test("Planner receives schema and request, never records", () => {
  const p = makePlannerPayload(table().headers, "Sort");
  assert.ok(!JSON.stringify(p).includes("001"));
  assert.deepEqual(JSON.parse(p.messages[1].content).columns, table().headers);
});
test("Injection-looking cell values remain literal strings", () => {
  const value = '"; DROP TABLE datasets;-- <script>alert(1)</script>';
  assert.equal(
    applyPlan(table(), {
      operations: [
        {
          op: "update",
          column: "brand",
          where: { column: "SKU", equals: "001" },
          value,
        },
      ],
    }).table.rows[0][2],
    value,
  );
});
for (const [input, expected] of [
  ["12,5", 12.5],
  [" 12.5 ", 12.5],
  ["0", 0],
  ["-10", -10],
  ["1 000", 1000],
  ["NaN", null],
  ["Infinity", null],
  ["", null],
  ["12mm", null],
  ["1e999", null],
])
  test("Numeric parsing " + JSON.stringify(input), () =>
    assert.equal(numberValue(input), expected),
  );
