import { scrypt, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import {
  digest,
  uuid,
  token,
  parse,
  fail,
  readJSON,
  requireOrigin,
  requireCSRF,
  rateLimit,
  json,
} from "./security.mjs";
const derive = promisify(scrypt);
let hashing = 0;
export async function hashPassword(password) {
  const salt = randomBytes(24);
  const key = await derive(password, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return "scrypt$32768$" + salt.toString("hex") + "$" + key.toString("hex");
}
export async function checkPassword(password, encoded) {
  const parts = encoded.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt" || parts[1] !== "32768")
    return false;
  const salt = Buffer.from(parts[2], "hex"),
    expected = Buffer.from(parts[3], "hex");
  if (salt.length !== 24 || expected.length !== 32) return false;
  const key = await derive(password, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return timingSafeEqual(key, expected);
}
export async function bootstrapAdmin(store, username, password) {
  const existing = await store.one(
    "SELECT id FROM users WHERE username=?",
    username,
  );
  if (existing) return;
  if (
    !/^[a-zA-Z0-9_.-]{1,64}$/.test(username) ||
    typeof password !== "string" ||
    password.length < 16 ||
    password.length > 256
  )
    throw Error(
      "Initial admin password must contain 16–256 characters, username must be simple ASCII",
    );
  await store.run(
    "INSERT INTO users (id,username,password_hash) VALUES (?,?,?)",
    uuid(),
    username,
    await hashPassword(password),
  );
}
export function cookieName(origin) {
  return origin.startsWith("https:") ? "__Host-datalens" : "datalens_session";
}
export async function authenticate(request, store, origin, now = Date.now()) {
  const value = (request.headers.get("cookie") || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(cookieName(origin) + "="))
    ?.split("=")[1];
  if (!value || !/^[a-f0-9]{64}$/.test(value)) return null;
  const row = await store.one(
    "SELECT s.owner,u.username FROM sessions s JOIN users u ON u.id=s.owner WHERE s.hash=? AND s.expires_at>?",
    await digest(value),
    now,
  );
  return row
    ? { id: row.owner, name: row.username, session: await digest(value) }
    : null;
}
export async function handleAuth(request, ctx) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/auth/")) return null;
  try {
    if (request.method !== "POST")
      fail(405, "method", "Метод не поддерживается");
    requireOrigin(request, ctx.origin);
    await rateLimit(ctx.store, "login-ip:" + ctx.ip, 10, 60);
    if (path === "/api/auth/login") {
      const data = parse(
        z
          .object({
            username: z.string().min(1).max(64),
            password: z.string().min(1).max(256),
          })
          .strict(),
        await readJSON(request, 4096),
      );
      await rateLimit(ctx.store, "login-user:" + data.username, 10, 60);
      if (hashing >= 3) fail(429, "login_busy", "Повторите вход позже");
      hashing++;
      let ok = false,
        user;
      try {
        user = await ctx.store.one(
          "SELECT id,username,password_hash FROM users WHERE username=?",
          data.username,
        );
        const dummy = "scrypt$32768$" + "01".repeat(24) + "$" + "01".repeat(32);
        ok = await checkPassword(data.password, user?.password_hash || dummy);
      } finally {
        hashing--;
      }
      if (!ok)
        fail(401, "login_failed", "Неверное имя пользователя или пароль");
      const session = token();
      await ctx.store.run(
        "INSERT INTO sessions (hash,owner,expires_at) VALUES (?,?,?)",
        await digest(session),
        user.id,
        Date.now() + 8 * 3600000,
      );
      const response = json({ ok: true });
      response.headers.set(
        "Set-Cookie",
        `${cookieName(ctx.origin)}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${ctx.origin.startsWith("https:") ? "; Secure" : ""}`,
      );
      return response;
    }
    if (path === "/api/auth/logout") {
      if (!ctx.user) fail(401, "authentication_required", "Войдите в сервис");
      await requireCSRF(request, ctx.store, ctx.user.id, ctx.origin);
      await readJSON(request, 4096);
      await ctx.store.run(
        "DELETE FROM sessions WHERE hash=?",
        ctx.user.session,
      );
      const response = json({ ok: true });
      response.headers.set(
        "Set-Cookie",
        `${cookieName(ctx.origin)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${ctx.origin.startsWith("https:") ? "; Secure" : ""}`,
      );
      return response;
    }
    fail(404, "not_found", "Маршрут не найден");
  } catch (e) {
    if (e.status)
      return json({ error: { code: e.code, message: e.message } }, e.status);
    return json(
      { error: { code: "internal_error", message: "Ошибка входа" } },
      500,
    );
  }
}
