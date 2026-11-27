import http from "node:http";
import { Readable } from "node:stream";
import { readFile, mkdir, readdir } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SQLiteStore, FileBlobs } from "./storage-node.mjs";
import { bootstrapAdmin, authenticate, handleAuth } from "./auth.mjs";
import { parseIsolated } from "./parser-node.mjs";
import { handleAPI } from "./api.mjs";
import { json, secHeaders, LIMITS } from "./security.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export async function migrate(store) {
  await store.run(
    "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY)",
  );
  const dir = join(root, "drizzle");
  for (const f of (await readdir(dir))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    if (await store.one("SELECT name FROM _migrations WHERE name=?", f))
      continue;
    const sql = await readFile(join(dir, f), "utf8");
    const statements = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    await store.batch([
      ...statements.map((s) => [s, []]),
      ["INSERT INTO _migrations (name) VALUES (?)", [f]],
    ]);
  }
}
async function secret(env, name) {
  if (env[name + "_FILE"])
    return (await readFile(env[name + "_FILE"], "utf8")).trim();
  return env[name] || "";
}
export async function createServer(env = process.env) {
  const origin = new URL(env.APP_ORIGIN || "http://localhost:8080");
  if (
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.username ||
    origin.password ||
    !["http:", "https:"].includes(origin.protocol) ||
    (origin.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
  )
    throw Error("APP_ORIGIN must be HTTPS, or HTTP on localhost only");
  const dataDir = resolve(env.DATA_DIR || join(root, ".data"));
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const store = new SQLiteStore(join(dataDir, "datalens.sqlite"));
  await migrate(store);
  await bootstrapAdmin(
    store,
    env.ADMIN_USERNAME || "admin",
    await secret(env, "ADMIN_PASSWORD"),
  );
  const blobs = new FileBlobs(join(dataDir, "blobs"));
  const runtime = {
    ...env,
    AGENT_TOKEN: await secret(env, "AGENT_TOKEN"),
    BRAVE_SEARCH_API_KEY: await secret(env, "BRAVE_SEARCH_API_KEY"),
  };
  const allowedAssets = new Map([
    ["/", "index.html"],
    ["/assets/app.js", "assets/app.js"],
    ["/assets/app.css", "assets/app.css"],
  ]);
  let active = 0;
  const server = http.createServer(
    {
      maxHeaderSize: 16384,
      requestTimeout: 30000,
      headersTimeout: 15000,
      keepAliveTimeout: 5000,
    },
    async (req, res) => {
      let response;
      const start = Date.now();
      try {
        if (req.headers.host !== origin.host) {
          response = json(
            {
              error: {
                code: "host_rejected",
                message: "Неверный адрес сервера",
              },
            },
            421,
          );
        } else if (active >= 12) {
          response = json(
            { error: { code: "server_busy", message: "Сервер занят" } },
            503,
          );
        } else {
          active++;
          try {
            const headers = new Headers();
            for (const [name, value] of Object.entries(req.headers))
              if (
                value !== undefined &&
                ![
                  "oai-authenticated-user-id",
                  "oai-authenticated-user-email",
                  "oai-authenticated-user-full-name",
                  "x-forwarded-for",
                  "x-forwarded-host",
                  "forwarded",
                ].includes(name)
              )
                headers.set(
                  name,
                  Array.isArray(value) ? value.join(",") : value,
                );
            const address = origin.origin + (req.url || "/");
            const request = new Request(address, {
              method: req.method,
              headers,
              ...(!["GET", "HEAD"].includes(req.method)
                ? { body: Readable.toWeb(req), duplex: "half" }
                : {}),
            });
            const path = new URL(address).pathname;
            if (path.startsWith("/api/")) {
              const ctx = {
                store,
                blobs,
                user: await authenticate(request, store, origin.origin),
                origin: origin.origin,
                env: runtime,
                ip: req.socket.remoteAddress || "unknown",
                authMode: "password",
                parser: parseIsolated,
              };
              response =
                (await handleAuth(request, ctx)) ||
                (await handleAPI(request, ctx));
            } else if (
              allowedAssets.has(path) &&
              ["GET", "HEAD"].includes(req.method)
            ) {
              const file = allowedAssets.get(path);
              const content = await readFile(join(root, "web-dist", file));
              response = new Response(content, {
                headers: {
                  ...secHeaders,
                  "Content-Type": file.endsWith(".js")
                    ? "text/javascript"
                    : file.endsWith(".css")
                      ? "text/css"
                      : "text/html; charset=utf-8",
                  "Content-Security-Policy":
                    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
                },
              });
            } else
              response = json(
                { error: { code: "not_found", message: "Маршрут не найден" } },
                404,
              );
          } finally {
            active--;
          }
        }
      } catch {
        response = json(
          { error: { code: "internal_error", message: "Внутренняя ошибка" } },
          500,
        );
      }
      for (const [k, v] of response.headers) res.setHeader(k, v);
      res.statusCode = response.status;
      if (origin.protocol === "https:")
        res.setHeader("Strict-Transport-Security", "max-age=31536000");
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      try {
        if (response.body) await Readable.fromWeb(response.body).pipe(res);
        else res.end();
      } catch {
        res.destroy();
      }
      if (env.LOG_REQUESTS === "true")
        console.log(
          JSON.stringify({
            method: req.method,
            status: response.status,
            duration_ms: Date.now() - start,
          }),
        );
    },
  );
  server.maxRequestsPerSocket = 100;
  server.maxConnections = 128;
  return {
    server,
    store,
    close: () =>
      new Promise((r) =>
        server.close(() => {
          store.close();
          r();
        }),
      ),
  };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server } = await createServer();
  const n = process.argv.indexOf("--port");
  const port =
    n >= 0 ? Number(process.argv[n + 1]) : Number(process.env.PORT || 8080);
  server.listen(port, "0.0.0.0", () =>
    console.log(`DataLens listening on port ${port}`),
  );
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
}
