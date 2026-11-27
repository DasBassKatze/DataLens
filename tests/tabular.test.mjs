import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "../vendor/xlsx.mjs";
import { zipSync, strToU8 } from "fflate";
import {
  parseCSV,
  parseText,
  inspectFile,
  importSheet,
  exportTable,
  inspectZip,
  validateTable,
} from "../server/tabular.mjs";
import { LIMITS } from "../server/security.mjs";
const enc = new TextEncoder();
for (const [name, csv, expected] of [
  ["semicolon", "sku;name\n00123;Деталь", [["00123", "Деталь"]]],
  ["comma", "sku,name\r\n00123,Part", [["00123", "Part"]]],
  ["tab", "sku\tname\n00123\tДеталь", [["00123", "Деталь"]]],
  ["quoted delimiter", 'sku;name\n01;"a;b"', [["01", "a;b"]]],
  ["multiline", 'sku,name\n01,"one\ntwo"', [["01", "one\ntwo"]]],
  ["escaped quote", 'sku,name\n01,"A ""B"""', [["01", 'A "B"']]],
  ["BOM", "\uFEFFsku,name\n01,деталь", [["01", "деталь"]]],
  ["quoted header", '"sku,part",name\n01,p', [["01", "p"]]],
  ["empty trailing", "sku;name\n01;", [["01", ""]]],
  ["CR newlines", "sku;name\r01;x", [["01", "x"]]],
  ["empty lines", "sku;name\n\n01;x\n\n", [["01", "x"]]],
])
  test("CSV " + name, () => assert.deepEqual(parseCSV(csv).rows, expected));
for (const [name, csv] of [
  ["unclosed", 'a,b\n"bad,x'],
  ["stray quote", 'a,b\na"b,x'],
  ["after quote", 'a,b\n"a"z,x'],
  ["ragged", "a,b\nx,y,z"],
  ["duplicate headers", "a,a\nx,y"],
  ["empty header", "a,\nx,y"],
  ["reserved", "__proto__,a\nx,y"],
  ["empty", ""],
  ["cell long", "a\n" + "x".repeat(LIMITS.cell + 1)],
])
  test("Reject CSV " + name, () => assert.throws(() => parseCSV(csv)));
for (const bookType of ["xlsx", "biff8"])
  test(
    "Excel " +
      bookType +
      " import sheet, formula cache, Cyrillic, zero prefixes",
    () => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ["Код", "Диаметр", "Формула"],
        ["00123", 280, 42],
      ]);
      ws.C2 = { t: "n", v: 42, f: "21*2" };
      XLSX.utils.book_append_sheet(wb, ws, "Товары");
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ["Код", "Код", ""],
          ["A", "B", 5],
        ]),
        "Другой",
      );
      XLSX.utils.book_append_sheet(wb, {}, "Пустой");
      const ext = bookType === "biff8" ? "xls" : "xlsx";
      const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType }));
      assert.equal(inspectFile(bytes, "parts." + ext).sheets.length, 3);
      assert.deepEqual(importSheet(bytes, ext, "Товары").rows, [
        ["00123", "280", "42"],
      ]);
      assert.deepEqual(importSheet(bytes, ext, "Другой").headers, [
        "Код",
        "Код (2)",
        "Столбец 3",
      ]);
      assert.throws(() => importSheet(bytes, ext, "Пустой"));
      assert.throws(() => importSheet(bytes, ext, "Нет"));
    },
  );
for (const name of ["evil.xlsx", "evil.xls"])
  test("Reject masqueraded " + name, () =>
    assert.throws(() =>
      inspectFile(enc.encode("<html><script>alert(1)</script></html>"), name),
    ),
  );
const basic = {
  "[Content_Types].xml": strToU8("<Types/>"),
  "xl/workbook.xml": strToU8("<workbook/>"),
};
for (const [name, entries] of [
  ["traversal", { "../pwn": strToU8("x") }],
  ["absolute", { "/pwn": strToU8("x") }],
  ["macro", { "xl/vbaProject.bin": strToU8("x") }],
  ["external links", { "xl/externalLinks/externalLink1.xml": strToU8("x") }],
  [
    "DTD",
    {
      "xl/worksheets/sheet1.xml": strToU8(
        '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>',
      ),
    },
  ],
  ["entity", { "xl/worksheets/sheet1.xml": strToU8('<!ENTITY foo "bar">') }],
  [
    "external relationship",
    {
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationship TargetMode="External" Target="http://127.0.0.1"/>',
      ),
    },
  ],
  ["embedded object", { "xl/embeddings/obj.bin": strToU8("x") }],
  ["zip bomb", { "xl/bomb.xml": new Uint8Array(2 * 1024 * 1024).fill(65) }],
])
  test("Reject XLSX " + name, () =>
    assert.throws(() => inspectZip(zipSync({ ...basic, ...entries }))),
  );
test("Reject >300 zip entries", () => {
  const many = Object.fromEntries(
    Array.from({ length: 301 }, (_, i) => ["file" + i, strToU8("a")]),
  );
  assert.throws(() => inspectZip(zipSync({ ...basic, ...many })));
});
for (const [name, data] of [
  ["object", "{}"],
  ["nested", '[{"a":{"b":1}}]'],
  ["proto", '[{"__proto__":"x"}]'],
  ["constructor", '[{"constructor":"x"}]'],
  ["empty", "[]"],
  ["null", "[null]"],
])
  test("Reject JSON " + name, () =>
    assert.throws(() => parseText(enc.encode(data), "json")),
  );
test("JSON scalar values and missing cells", () =>
  assert.deepEqual(
    parseText(enc.encode('[{"a":"001","b":null},{"a":12,"c":true}]'), "json"),
    {
      headers: ["a", "b", "c"],
      rows: [
        ["001", "", ""],
        ["12", "", "true"],
      ],
    },
  ));
test("CSV export prevents formula injection in headers and cells", () => {
  const table = {
    headers: ["=header", "value"],
    rows: [
      ["=1+1", " +cmd"],
      ["\t@SUM(1)", '\r-HYPERLINK("x")'],
    ],
  };
  const csv = new TextDecoder().decode(exportTable(table, "csv").bytes);
  assert.ok(csv.includes('"\'=header"'));
  assert.ok(csv.includes('"\' +cmd"'));
  assert.ok(csv.includes('"\'\t@SUM(1)"'));
});
test("XLSX export uses text cells, never formula nodes", () => {
  const exported = exportTable(
    {
      headers: ["sku", "value"],
      rows: [["00123", '=HYPERLINK("https://evil")']],
    },
    "xlsx",
  );
  const wb = XLSX.read(exported.bytes, { type: "array" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  assert.equal(ws.A2.v, "00123");
  assert.equal(ws.B2.t, "s");
  assert.equal(ws.B2.f, undefined);
});
test("JSON export does not prepend apostrophes", () =>
  assert.equal(
    JSON.parse(
      new TextDecoder().decode(
        exportTable({ headers: ["x"], rows: [["=1"]] }, "json").bytes,
      ),
    )[0].x,
    "=1",
  ));
test("Reject export format injection", () =>
  assert.throws(() =>
    exportTable({ headers: ["x"], rows: [["1"]] }, "csv\r\nX-Bad:1"),
  ));
for (const [name, table] of [
  [
    "width",
    { headers: Array.from({ length: 101 }, (_, i) => "c" + i), rows: [] },
  ],
  [
    "rows",
    {
      headers: ["x"],
      rows: Array.from({ length: LIMITS.rows + 1 }, () => ["x"]),
    },
  ],
  [
    "cells",
    {
      headers: Array.from({ length: 100 }, (_, i) => "c" + i),
      rows: Array.from({ length: 2001 }, () => Array(100).fill("x")),
    },
  ],
  ["control", { headers: ["x"], rows: [["a\u0000b"]] }],
])
  test("Table limit " + name, () => assert.throws(() => validateTable(table)));
test("Reject UTF-16 XML entities before spreadsheet parser", () => {
  const xml = Buffer.from('<!DOCTYPE x [<!ENTITY y "z">]>', "utf16le");
  assert.throws(() =>
    inspectZip(zipSync({ ...basic, "xl/worksheets/sheet1.xml": xml })),
  );
});
test("Reject external hyperlink in legacy XLS", () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([["a"], ["click"]]);
  ws.A2.l = { Target: "https://evil.example.com" };
  XLSX.utils.book_append_sheet(wb, ws, "Data");
  const bytes = new Uint8Array(
    XLSX.write(wb, { bookType: "biff8", type: "array" }),
  );
  assert.throws(() => inspectFile(bytes, "test.xls"));
});
