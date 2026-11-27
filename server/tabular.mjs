import * as XLSX from "../vendor/xlsx.mjs";
import { Unzip, UnzipInflate } from "fflate";
import { LIMITS, fail, col, text, safeFilename } from "./security.mjs";
const utf8 = new TextDecoder("utf-8", { fatal: true });
export function validateTable(table) {
  if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows))
    fail(400, "invalid_table", "Некорректная таблица");
  const { headers, rows } = table;
  if (
    !headers.length ||
    headers.length > LIMITS.columns ||
    rows.length > LIMITS.rows ||
    rows.length * headers.length > LIMITS.cells
  )
    fail(
      413,
      "table_limit",
      "Лимит: 20 000 строк, 100 столбцов, 200 000 ячеек",
    );
  if (
    new Set(headers).size !== headers.length ||
    headers.some((h) => !col.safeParse(h).success)
  )
    fail(
      400,
      "invalid_columns",
      "Столбцы должны иметь уникальные непустые названия длиной до 128 символов",
    );
  if (
    rows.some(
      (r) =>
        !Array.isArray(r) ||
        r.length !== headers.length ||
        r.some((v) => !text.safeParse(v).success),
    )
  )
    fail(
      400,
      "invalid_cells",
      "Некорректные ячейки: разрешён текст до 4096 символов",
    );
  if (new TextEncoder().encode(JSON.stringify(table)).length > LIMITS.snapshot)
    fail(413, "snapshot_limit", "Размер данных таблицы превышает 1,5 МБ");
  return table;
}
export function parseCSV(input) {
  const s = input.replace(/^\uFEFF/, "");
  let quoted = false;
  const counts = { ";": 0, ",": 0, "\t": 0 };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quoted && s[i + 1] === '"') {
        i++;
        continue;
      }
      quoted = !quoted;
    } else if (!quoted) {
      if (c === "\n" || c === "\r") break;
      if (c in counts) counts[c]++;
    }
  }
  const delimiter = Object.keys(counts).sort(
    (a, b) => counts[b] - counts[a],
  )[0];
  const out = [];
  let row = [],
    cell = "",
    inQuotes = false,
    afterQuote = false;
  const pushCell = () => {
    if (cell.length > LIMITS.cell)
      fail(413, "cell_limit", "Слишком длинная ячейка");
    row.push(cell);
    cell = "";
    afterQuote = false;
    if (row.length > LIMITS.columns)
      fail(413, "column_limit", "Слишком много столбцов");
  };
  const pushRow = () => {
    pushCell();
    if (row.some((v) => v !== "")) out.push(row);
    row = [];
    if (out.length > LIMITS.rows + 1)
      fail(413, "row_limit", "Слишком много строк");
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (inQuotes && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (inQuotes) {
        inQuotes = false;
        afterQuote = true;
      } else if (cell === "" && !afterQuote) inQuotes = true;
      else fail(400, "csv_quotes", "Некорректные кавычки CSV");
    } else if (!inQuotes && c === delimiter) pushCell();
    else if (!inQuotes && (c === "\r" || c === "\n")) {
      if (c === "\r" && s[i + 1] === "\n") i++;
      pushRow();
    } else {
      if (afterQuote)
        fail(400, "csv_quotes", "Символы после закрывающей кавычки CSV");
      cell += c;
      if (cell.length > LIMITS.cell)
        fail(413, "cell_limit", "Слишком длинная ячейка");
    }
  }
  if (inQuotes) fail(400, "csv_quotes", "Незакрытая кавычка CSV");
  pushRow();
  if (!out.length) fail(400, "empty_file", "Пустая таблица");
  const headers = out.shift().map((s) => s.trim());
  return validateTable({ headers, rows: out });
}
export function inspectZip(bytes) {
  let total = 0,
    count = 0;
  const names = new Set();
  const unzip = new Unzip((file) => {
    count++;
    if (count > 300)
      fail(413, "zip_entries", "Слишком много файлов внутри книги");
    const name = file.name;
    if (
      names.has(name) ||
      /[\\\x00]/.test(name) ||
      name.startsWith("/") ||
      name.split("/").some((p) => p === "..")
    )
      fail(400, "zip_path", "Недопустимая структура книги");
    names.add(name);
    if (/vba|macrosheets|externalLinks|embeddings|connections\.xml/i.test(name))
      fail(
        400,
        "active_content",
        "Книга содержит макросы, внешние связи или вложенные объекты",
      );
    let size = 0;
    const xml = [];
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      total += chunk.length;
      if (
        total > LIMITS.expanded ||
        size > 8 * 1024 * 1024 ||
        total > Math.max(bytes.length * 100, 1024 * 1024)
      )
        fail(413, "zip_bomb", "Слишком большой распакованный размер книги");
      if (/\.(xml|rels)$/i.test(name)) xml.push(chunk);
      if (final && xml.length) {
        const merged = new Uint8Array(size);
        let o = 0;
        for (const c of xml) {
          merged.set(c, o);
          o += c.length;
        }
        const content = new TextDecoder("utf-8", { fatal: true }).decode(
          merged,
        );
        if (
          content.includes("\u0000") ||
          /<!DOCTYPE|<!ENTITY/i.test(content) ||
          /TargetMode\s*=\s*["']External["']/i.test(content)
        )
          fail(
            400,
            "external_xml",
            "Внешние ссылки и XML-сущности в книге не разрешены",
          );
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    for (let p = 0; p < bytes.length; p += 1024)
      unzip.push(bytes.subarray(p, p + 1024), p + 1024 >= bytes.length);
  } catch (e) {
    if (e.status) throw e;
    fail(400, "invalid_zip", "Повреждённая или неподдерживаемая книга XLSX");
  }
  if (!names.has("[Content_Types].xml") || !names.has("xl/workbook.xml"))
    fail(400, "invalid_xlsx", "Файл не является книгой XLSX");
  return { total, count };
}
export function readWorkbook(bytes, ext) {
  if (ext === "xlsx") {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b)
      fail(400, "file_signature", "Содержимое файла не соответствует XLSX");
    inspectZip(bytes);
  } else {
    const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (!ole.every((v, i) => bytes[i] === v))
      fail(
        400,
        "file_signature",
        "Для XLS поддерживается бинарная книга Excel 97–2003; пересохраните файл при необходимости",
      );
  }
  let wb;
  try {
    wb = XLSX.read(bytes, {
      type: "array",
      cellFormula: true,
      cellHTML: false,
      cellDates: false,
      bookVBA: true,
      sheetRows: LIMITS.rows + 2,
    });
  } catch {
    fail(
      400,
      "workbook_error",
      "Книга повреждена, зашифрована или защищена паролем",
    );
  }
  if (wb.vbaraw || wb.SheetNames.length > 30)
    fail(
      400,
      "workbook_rejected",
      "Книга содержит макросы или больше 30 листов",
    );
  const externalFormula = (formula) =>
    typeof formula === "string" &&
    (/\[[^\]]+\][^!]*!/.test(formula) ||
      /(?:WEBSERVICE|HYPERLINK|RTD|DDE)\s*\(/i.test(formula));
  if ((wb.Workbook?.Names || []).some((n) => externalFormula(n.Ref)))
    fail(400, "external_formula", "Внешние ссылки в формулах запрещены");
  for (const name of wb.SheetNames) {
    const sh = wb.Sheets[name];
    for (const [address, cell] of Object.entries(sh)) {
      if (address.startsWith("!")) continue;
      if (
        externalFormula(cell.f) ||
        (cell.l?.Target && !cell.l.Target.startsWith("#"))
      )
        fail(
          400,
          "external_formula",
          "Внешние ссылки в формулах и ячейках запрещены",
        );
    }
    if (sh["!type"] === "macro")
      fail(400, "macros_rejected", "Макролисты запрещены");
    const ref = sh["!fullref"] || sh["!ref"];
    if (ref) {
      const r = XLSX.utils.decode_range(ref);
      if (
        r.e.r - r.s.r > LIMITS.rows ||
        r.e.c - r.s.c + 1 > LIMITS.columns ||
        (r.e.r - r.s.r + 1) * (r.e.c - r.s.c + 1) >
          LIMITS.cells + LIMITS.columns
      )
        fail(413, "sheet_limit", "Лист превышает лимит строк или столбцов");
    }
  }
  return wb;
}
function normalizeHeaders(values) {
  const used = new Set();
  return values.map((v, i) => {
    let base = String(v ?? "").trim() || `Столбец ${i + 1}`;
    if (!col.safeParse(base).success)
      fail(400, "column_name", "Недопустимое название столбца");
    let name = base,
      n = 2;
    while (used.has(name)) name = base.slice(0, 115) + ` (${n++})`;
    used.add(name);
    return name;
  });
}
export function inspectFile(bytes, name) {
  const { ext } = safeFilename(name);
  if (!bytes.length) fail(400, "empty_file", "Файл пуст");
  if (bytes.length > LIMITS.upload)
    fail(413, "upload_limit", "Максимальный размер файла — 5 МБ");
  if (ext === "csv" || ext === "json") {
    const table = parseText(bytes, ext);
    return {
      kind: ext,
      sheets: [{ name: "Таблица", hidden: false, rows: table.rows.length }],
    };
  }
  const wb = readWorkbook(bytes, ext);
  return {
    kind: ext,
    sheets: wb.SheetNames.map((n, i) => ({
      name: n,
      hidden: !!wb.Workbook?.Sheets?.[i]?.Hidden,
    })),
  };
}
export function parseText(bytes, ext) {
  let s;
  try {
    s = utf8.decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    fail(400, "encoding", "CSV/JSON должен быть в кодировке UTF-8");
  }
  if (ext === "csv") return parseCSV(s);
  let data;
  try {
    data = JSON.parse(s, (k, v) => {
      if (["__proto__", "constructor", "prototype"].includes(k))
        throw Error("reserved");
      return v;
    });
  } catch {
    fail(
      400,
      "invalid_json",
      "Некорректный JSON или зарезервированное имя поля",
    );
  }
  if (
    !Array.isArray(data) ||
    !data.length ||
    data.length > LIMITS.rows ||
    data.some((r) => !r || typeof r !== "object" || Array.isArray(r))
  )
    fail(400, "json_table", "Нужен непустой массив объектов");
  const headers = [...new Set(data.flatMap(Object.keys))];
  const scalar = (v) => {
    if (v === null || v === undefined) return "";
    if (["string", "number", "boolean"].includes(typeof v)) return String(v);
    fail(
      400,
      "nested_cell",
      "Вложенные объекты и массивы в ячейках не поддерживаются",
    );
  };
  return validateTable({
    headers,
    rows: data.map((r) => headers.map((h) => scalar(r[h]))),
  });
}
export function importSheet(bytes, kind, sheetName) {
  if (kind === "csv" || kind === "json") {
    if (sheetName !== "Таблица") fail(400, "sheet_not_found", "Лист не найден");
    return parseText(bytes, kind);
  }
  const wb = readWorkbook(bytes, kind);
  if (!wb.SheetNames.includes(sheetName))
    fail(400, "sheet_not_found", "Лист не найден");
  const sheet = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: false,
  });
  if (matrix.length < 2)
    fail(400, "empty_sheet", "На листе нет заголовка и строк данных");
  const header = matrix.shift();
  const width = matrix.reduce((n, r) => Math.max(n, r.length), header.length);
  const headers = normalizeHeaders(
    Array.from({ length: width }, (_, i) => header[i] ?? ""),
  );
  return validateTable({
    headers,
    rows: matrix.map((r) => headers.map((_, i) => String(r[i] ?? ""))),
  });
}
export function exportTable(table, format) {
  validateTable(table);
  if (format === "json")
    return {
      type: "application/json",
      bytes: new TextEncoder().encode(
        JSON.stringify(
          table.rows.map((r) =>
            Object.fromEntries(table.headers.map((h, i) => [h, r[i]])),
          ),
          null,
          2,
        ),
      ),
    };
  if (format === "csv") {
    const quote = (v) =>
      '"' +
      (/^[\s\uFEFF]*[=+\-@]/u.test(v) ? "'" : "") +
      v.replace(/"/g, '""') +
      '"';
    return {
      type: "text/csv; charset=utf-8",
      bytes: new TextEncoder().encode(
        "\uFEFF" +
          [table.headers, ...table.rows]
            .map((r) => r.map(quote).join(";"))
            .join("\r\n"),
      ),
    };
  }
  if (format === "xlsx") {
    const ws = XLSX.utils.aoa_to_sheet([table.headers, ...table.rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Результат");
    return {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      bytes: XLSX.write(wb, { type: "array", bookType: "xlsx" }),
    };
  }
  fail(400, "format", "Формат выгрузки: CSV, JSON или XLSX");
}
