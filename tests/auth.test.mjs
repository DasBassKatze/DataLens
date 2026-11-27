import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  hashPassword,
  checkPassword,
  bootstrapAdmin,
  authenticate,
  handleAuth,
  cookieName,
} from "../server/auth.mjs";
import { FileBlobs, SQLiteStore } from "../server/storage-node.mjs";
import { migrate, createServer } from "../server/node.mjs";
import { issueCSRF } from "../server/security.mjs";
test("Scrypt salted hashing and constant-time comparison", async () => {
  const a = await hashPassword("strong-password-123"),
    b = await hashPassword("strong-password-123");
  assert.notEqual(a, b);
  assert.equal(await checkPassword("strong-password-123", a), true);
  assert.equal(await checkPassword("wrong", a), false);
  assert.ok(!a.includes("strong-password"));
});
for (const password of ["", "short", "x".repeat(257)])
  test(
    "Bootstrap rejects invalid password length " + password.length,
    async () => {
      const db = new SQLiteStore();
      try {
        await migrate(db);
        await assert.rejects(bootstrapAdmin(db, "admin", password));
      } finally {
        db.close();
      }
    },
  );
test("Login, session, logout, cookie flags and no identity-header spoofing", async () => {
  const store = new SQLiteStore();
  try {
    await migrate(store);
    await bootstrapAdmin(store, "admin", "a-strong-password-123");
    const origin = "https://datalens.example",
      base = { store, origin, ip: "127.0.0.1", user: null };
    const request = (data, extra = {}) =>
      new Request(origin + "/api/auth/login", {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...extra,
        },
        body: JSON.stringify(data),
      });
    const bad = await handleAuth(
      request({ username: "admin", password: "wrong" }),
      base,
    );
    assert.equal(bad.status, 401);
    const absent = await handleAuth(
      request({ username: "nobody", password: "wrong" }),
      base,
    );
    assert.equal(absent.status, 401);
    assert.deepEqual(await bad.json(), await absent.json());
    const login = await handleAuth(
      request({ username: "admin", password: "a-strong-password-123" }),
      base,
    );
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie");
    assert.ok(cookie.includes("__Host-datalens="));
    for (const flag of ["HttpOnly", "SameSite=Strict", "Secure", "Path=/"])
      assert.ok(cookie.includes(flag));
    const user = await authenticate(
      new Request(origin, { headers: { Cookie: cookie.split(";")[0] } }),
      store,
      origin,
    );
    assert.equal(user.name, "admin");
    assert.equal(
      await authenticate(
        new Request(origin, {
          headers: { "oai-authenticated-user-id": user.id },
        }),
        store,
        origin,
      ),
      null,
    );
    const csrf = await issueCSRF(store, user.id);
    const logout = await handleAuth(
      new Request(origin + "/api/auth/logout", {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: "{}",
      }),
      { ...base, user },
    );
    assert.equal(logout.status, 200);
    assert.equal(
      await authenticate(
        new Request(origin, { headers: { Cookie: cookie.split(";")[0] } }),
        store,
        origin,
      ),
      null,
    );
  } finally {
    store.close();
  }
});
test("Cross-origin login is rejected before hashing", async () => {
  const store = new SQLiteStore();
  try {
    await migrate(store);
    const r = await handleAuth(
      new Request("https://a/api/auth/login", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      { store, origin: "https://a", ip: "x" },
    );
    assert.equal(r.status, 403);
  } finally {
    store.close();
  }
});
test("File storage never resolves traversal, absolute paths, names from uploads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "datalens-test-"));
  try {
    const storage = new FileBlobs(dir);
    for (const key of ["../x", "/etc/passwd", "x.csv", "id/../../secret"])
      await assert.rejects(storage.get(key));
    const key = "00000000-0000-4000-8000-000000000001.json";
    await storage.put(key, new TextEncoder().encode("test"));
    assert.equal(new TextDecoder().decode(await storage.get(key)), "test");
    await storage.delete(key);
    await assert.rejects(storage.get(key));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
for (const origin of [
  "http://example.com",
  "file:///etc/passwd",
  "https://user:pass@example.com",
  "https://example.com/path",
  "https://example.com?x=y",
])
  test(
    "Reject deployment origin " + origin,
    async () => await assert.rejects(createServer({ APP_ORIGIN: origin })),
  );
const rawFetch = (url, opts = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      url,
      { method: opts.method || "GET", headers: opts.headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode,
              headers: res.headers,
            }),
          ),
        );
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
test("Real HTTP server auth, CSP, persistence and spoofed Host", async () => {
  const dir = await mkdtemp(join(tmpdir(), "datalens-http-"));
  let app;
  try {
    app = await createServer({
      APP_ORIGIN: "http://localhost:8080",
      DATA_DIR: dir,
      ADMIN_PASSWORD: "integration-password-123",
      AGENT_TOKEN: "a".repeat(64),
    });
    await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
    const url = "http://127.0.0.1:" + app.server.address().port;
    const r = await rawFetch(url + "/api/me", {
      headers: {
        Host: "localhost:8080",
        "oai-authenticated-user-id": "forged",
      },
    });
    assert.equal(r.status, 401);
    const host = await rawFetch(url + "/api/health", {
      headers: { Host: "evil.example" },
    });
    assert.equal(host.status, 421);
    const home = await rawFetch(url + "/", {
      headers: { Host: "localhost:8080" },
    });
    assert.equal(home.status, 200);
    const csp = home.headers.get("content-security-policy");
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(!csp.includes("unsafe-inline"));
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
    const login = await rawFetch(url + "/api/auth/login", {
      method: "POST",
      headers: {
        Host: "localhost:8080",
        Origin: "http://localhost:8080",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: "admin",
        password: "integration-password-123",
      }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const me = await rawFetch(url + "/api/me", {
      headers: { Host: "localhost:8080", Cookie: cookie },
    });
    assert.equal(me.status, 200);
    const who = await me.json();
    assert.equal(who.user.name, "admin");
    assert.ok(who.csrf);
    assert.ok(!JSON.stringify(who).includes("integration-password"));
    await app.close();
    app = null;
    const db = new SQLiteStore(join(dir, "datalens.sqlite"));
    assert.equal((await db.one("SELECT COUNT(*) AS n FROM users")).n, 1);
    db.close();
  } finally {
    if (app) await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
