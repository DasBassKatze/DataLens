import { z } from "zod";
export const LIMITS = Object.freeze({
  upload: 5 * 1024 * 1024,
  expanded: 16 * 1024 * 1024,
  json: 256 * 1024,
  snapshot: 1500000,
  rows: 20000,
  columns: 100,
  cells: 200000,
  cell: 4096,
  quota: 100 * 1024 * 1024,
});
export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const fail = (status, code, message) => {
  throw new AppError(status, code, message);
};
export const uuid = () => crypto.randomUUID();
export const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
export async function digest(s) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length)
    return false;
  let n = 0;
  for (let i = 0; i < a.length; i++) n |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return n === 0;
}
export function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success)
    fail(
      400,
      "invalid_request",
      "Недопустимые параметры запроса: " +
        r.error.issues
          .slice(0, 3)
          .map((x) => x.path.join(".") + ": " + x.message)
          .join("; "),
    );
  return r.data;
}
export const idSchema = z.string().uuid();
export const text = z
  .string()
  .max(LIMITS.cell)
  .refine(
    (s) => !/[\u0000\u000b\u000c]/u.test(s),
    "Запрещённый управляющий символ",
  );
export const col = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (s) => !["__proto__", "prototype", "constructor"].includes(s),
    "Зарезервированное имя столбца",
  );
export const secHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...secHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}
export async function readBytes(request, max) {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > max))
    fail(413, "body_too_large", "Превышен допустимый размер запроса");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        fail(413, "body_too_large", "Превышен допустимый размер запроса");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.length;
  }
  return bytes;
}
export async function readJSON(request, max = LIMITS.json) {
  if (
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") || "",
    )
  )
    fail(415, "content_type", "Нужен Content-Type: application/json");
  const bytes = await readBytes(request, max);
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      (k, v) => {
        if (["__proto__", "constructor", "prototype"].includes(k))
          throw Error("reserved");
        return v;
      },
    );
  } catch {
    fail(
      400,
      "invalid_json",
      "Некорректный JSON или зарезервированное имя поля",
    );
  }
}
export function requireOrigin(request, origin) {
  const found = request.headers.get("origin"),
    site = request.headers.get("sec-fetch-site");
  if (found !== origin || site === "cross-site")
    fail(
      403,
      "origin_rejected",
      "Запрос разрешён только из интерфейса этого сервиса",
    );
}
export async function issueCSRF(store, owner, now = Date.now()) {
  const t = token();
  await store.run("DELETE FROM csrf_tokens WHERE expires_at < ?", now);
  await store.run(
    "INSERT INTO csrf_tokens (hash,owner,expires_at) VALUES (?,?,?)",
    await digest(t),
    owner,
    now + 3600000,
  );
  return t;
}
export async function requireCSRF(
  request,
  store,
  owner,
  origin,
  now = Date.now(),
) {
  requireOrigin(request, origin);
  const t = request.headers.get("x-csrf-token") || "";
  if (!/^[a-f0-9]{64}$/.test(t))
    fail(403, "csrf_rejected", "Обновите страницу: защитный токен отсутствует");
  const entry = await store.one(
    "SELECT hash FROM csrf_tokens WHERE hash=? AND owner=? AND expires_at>?",
    await digest(t),
    owner,
    now,
  );
  if (!entry)
    fail(403, "csrf_rejected", "Защитный токен истёк. Обновите страницу");
}
export async function rateLimit(
  store,
  key,
  limit,
  seconds = 60,
  now = Date.now(),
) {
  const bucket = Math.floor(now / (seconds * 1000));
  const k = await digest(key + ":" + bucket);
  await store.run(
    "INSERT INTO rate_buckets (key,count,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1",
    k,
    (bucket + 2) * seconds * 1000,
  );
  const row = await store.one("SELECT count FROM rate_buckets WHERE key=?", k);
  if (row.count > limit)
    fail(429, "rate_limit", "Слишком много запросов. Повторите позже");
}
export function safeFilename(value) {
  if (
    typeof value !== "string" ||
    value.length > 180 ||
    /[\x00-\x1f\x7f/\\:]/.test(value) ||
    value === "." ||
    value === ".."
  )
    fail(400, "filename_rejected", "Недопустимое имя файла");
  const ext = value.split(".").pop().toLowerCase();
  if (!["csv", "json", "xls", "xlsx"].includes(ext))
    fail(415, "unsupported_file", "Допустимы CSV, JSON, XLS и XLSX");
  return { name: value, ext };
}
export function safeSourceURL(value) {
  try {
    if (typeof value !== "string" || value.length > 2000) return null;
    const u = new URL(value);
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      u.port ||
      u.hostname.includes(":") ||
      /^\d+(\.\d+)*$/.test(u.hostname) ||
      !u.hostname.includes(".") ||
      /(^|\.)(localhost|local|internal|test|invalid)$/.test(u.hostname) ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(u.hostname)
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
