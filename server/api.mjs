import { z } from "zod";
import {
  AppError,
  LIMITS,
  fail,
  uuid,
  token,
  digest,
  equal,
  parse,
  col,
  text,
  idSchema,
  json,
  secHeaders,
  readBytes,
  readJSON,
  requireCSRF,
  issueCSRF,
  rateLimit,
  safeFilename,
} from "./security.mjs";
import {
  inspectFile,
  importSheet,
  exportTable,
  validateTable,
} from "./tabular.mjs";
import {
  applyPlan,
  diffTables,
  planSchema,
  modelSchema,
  presentModelResult,
} from "./plans.mjs";
import {
  authenticateAgent,
  pollAgent,
  completeAgent,
  queueChat,
} from "./queue.mjs";
import { searchEvidence, buildConsensus } from "./providers.mjs";
const emptyPolicy = {
  model_allowed: false,
  internet_allowed: false,
  search_columns: [],
};
const titleSchema = z
  .string()
  .min(1)
  .max(180)
  .refine((v) => !/[\x00-\x1f\x7f]/.test(v));
async function reserve(store, owner, size) {
  await store.run(
    "INSERT INTO quotas (owner,bytes) VALUES (?,0) ON CONFLICT(owner) DO NOTHING",
    owner,
  );
  const r = await store.run(
    "UPDATE quotas SET bytes=bytes+? WHERE owner=? AND bytes+?<=?",
    size,
    owner,
    size,
    LIMITS.quota,
  );
  if (!r.changes)
    fail(413, "storage_quota", "Лимит хранилища пользователя — 100 МБ");
}
async function putBlob(ctx, owner, data, extension) {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  await reserve(ctx.store, owner, bytes.length);
  const key = uuid() + extension;
  try {
    await ctx.blobs.put(key, bytes);
  } catch (e) {
    await ctx.store.run(
      "UPDATE quotas SET bytes=MAX(0,bytes-?) WHERE owner=?",
      bytes.length,
      owner,
    );
    throw e;
  }
  return { key, bytes: bytes.length };
}
async function discard(ctx, owner, key, bytes) {
  await ctx.blobs.delete(key);
  await ctx.store.run(
    "UPDATE quotas SET bytes=MAX(0,bytes-?) WHERE owner=?",
    bytes,
    owner,
  );
}
async function cleanup(ctx, owner, now) {
  const uploads = await ctx.store.all(
    "SELECT id,blob_key,bytes FROM uploads WHERE owner=? AND expires_at<=? LIMIT 10",
    owner,
    now,
  );
  for (const u of uploads) {
    const r = await ctx.store.run(
      "DELETE FROM uploads WHERE id=? AND owner=?",
      u.id,
      owner,
    );
    if (r.changes) await discard(ctx, owner, u.blob_key, u.bytes);
  }
  const props = await ctx.store.all(
    "SELECT id,blob_key,bytes FROM proposals WHERE owner=? AND status='pending' AND expires_at<=? LIMIT 10",
    owner,
    now,
  );
  for (const p of props) {
    const r = await ctx.store.run(
      "DELETE FROM proposals WHERE id=? AND owner=? AND status='pending'",
      p.id,
      owner,
    );
    if (r.changes) await discard(ctx, owner, p.blob_key, p.bytes);
  }
  await ctx.store.run(
    "UPDATE jobs SET status='expired',payload='{}',result=NULL WHERE owner=? AND expires_at<=? AND status IN ('queued','leased')",
    owner,
    now,
  );
  await ctx.store.run("DELETE FROM rate_buckets WHERE expires_at<?", now);
  await ctx.store.run("DELETE FROM sessions WHERE expires_at<?", now);
  await ctx.store.run(
    "DELETE FROM jobs WHERE expires_at<? AND status NOT IN ('queued','leased')",
    now - 86400000,
  );
}
async function owned(ctx, id) {
  parse(idSchema, id);
  const ds = await ctx.store.one(
    "SELECT * FROM datasets WHERE id=? AND owner=?",
    id,
    ctx.user.id,
  );
  if (!ds) fail(404, "not_found", "Таблица не найдена");
  return ds;
}
async function getVersion(ctx, ds, id) {
  parse(idSchema, id);
  const v = await ctx.store.one(
    "SELECT * FROM versions WHERE id=? AND dataset_id=? AND owner=?",
    id,
    ds.id,
    ctx.user.id,
  );
  if (!v) fail(404, "not_found", "Версия не найдена");
  return {
    record: v,
    table: JSON.parse(
      new TextDecoder().decode(await ctx.blobs.get(v.blob_key)),
    ),
  };
}
async function audit(ctx, datasetId, operation) {
  await ctx.store.run(
    "INSERT INTO events (id,owner,dataset_id,operation,created_at) VALUES (?,?,?,?,?)",
    uuid(),
    ctx.user.id,
    datasetId,
    operation,
    ctx.now,
  );
}
function dsPublic(d) {
  return {
    id: d.id,
    title: d.title,
    head: d.head,
    policy: JSON.parse(d.policy),
    policy_revision: d.policy_revision,
    created_at: d.created_at,
    updated_at: d.updated_at,
  };
}
async function propose(ctx, ds, base, plan, override = null) {
  if (base !== ds.head)
    fail(
      409,
      "stale_version",
      "Таблица изменилась. Обновите данные и создайте новый предпросмотр",
    );
  const { table } = await getVersion(ctx, ds, base);
  const applied = override
    ? { table: override, diff: diffTables(table, override), plan }
    : applyPlan(table, plan);
  validateTable(applied.table);
  const count = await ctx.store.one(
    "SELECT COUNT(*) AS n FROM versions WHERE dataset_id=? AND owner=?",
    ds.id,
    ctx.user.id,
  );
  if (count.n >= 100)
    fail(413, "version_limit", "Достигнут лимит 100 версий таблицы");
  const { key, bytes } = await putBlob(
    ctx,
    ctx.user.id,
    JSON.stringify(applied.table),
    ".json",
  );
  const id = uuid(),
    newVersion = uuid(),
    confirmToken = token();
  try {
    await ctx.store.run(
      "INSERT INTO proposals (id,owner,dataset_id,base_version,policy_revision,result_version,blob_key,bytes,row_count,column_count,plan,diff,token_hash,status,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      id,
      ctx.user.id,
      ds.id,
      base,
      ds.policy_revision,
      newVersion,
      key,
      bytes,
      applied.table.rows.length,
      applied.table.headers.length,
      JSON.stringify(applied.plan),
      JSON.stringify(applied.diff),
      await digest(confirmToken),
      "pending",
      ctx.now + 900000,
      ctx.now,
    );
  } catch (e) {
    await discard(ctx, ctx.user.id, key, bytes);
    throw e;
  }
  return {
    id,
    confirmation_token: confirmToken,
    base_version: base,
    expires_at: ctx.now + 900000,
    diff: applied.diff,
    plan: applied.plan,
    preview: {
      headers: applied.table.headers,
      rows: applied.table.rows.slice(0, 10),
      total: applied.table.rows.length,
    },
    requires_confirmation: true,
  };
}
async function commit(ctx, ds, id, confirmation) {
  parse(idSchema, id);
  const p = await ctx.store.one(
    "SELECT * FROM proposals WHERE id=? AND dataset_id=? AND owner=?",
    id,
    ds.id,
    ctx.user.id,
  );
  if (!p) fail(404, "not_found", "Предпросмотр не найден");
  if (!equal(p.token_hash, await digest(confirmation)))
    fail(403, "confirmation_invalid", "Неверный токен подтверждения");
  if (p.status === "applied")
    return { version: p.result_version, replayed: true };
  if (p.expires_at <= ctx.now)
    fail(
      410,
      "confirmation_expired",
      "Подтверждение истекло. Создайте новый предпросмотр",
    );
  if (ds.head !== p.base_version || ds.policy_revision !== p.policy_revision)
    fail(
      409,
      "stale_version",
      "Данные или разрешения изменились. Создайте новый предпросмотр",
    );
  const condition =
    "EXISTS (SELECT 1 FROM datasets d JOIN proposals p ON p.dataset_id=d.id WHERE d.id=? AND d.owner=? AND d.head=? AND d.policy_revision=? AND p.id=? AND p.owner=? AND p.status='pending' AND p.expires_at>?)";
  const args = [
    ds.id,
    ctx.user.id,
    p.base_version,
    p.policy_revision,
    p.id,
    ctx.user.id,
    ctx.now,
  ];
  const r = await ctx.store.batch([
    [
      `INSERT INTO versions (id,dataset_id,owner,blob_key,bytes,row_count,column_count,summary,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE ${condition}`,
      [
        p.result_version,
        ds.id,
        ctx.user.id,
        p.blob_key,
        p.bytes,
        p.row_count,
        p.column_count,
        "Подтверждённая обработка",
        ctx.now,
        ...args,
      ],
    ],
    [
      "UPDATE datasets SET head=?,updated_at=? WHERE id=? AND owner=? AND head=? AND EXISTS (SELECT 1 FROM versions WHERE id=? AND owner=?)",
      [
        p.result_version,
        ctx.now,
        ds.id,
        ctx.user.id,
        p.base_version,
        p.result_version,
        ctx.user.id,
      ],
    ],
    [
      "UPDATE proposals SET status='applied' WHERE id=? AND owner=? AND EXISTS (SELECT 1 FROM datasets WHERE id=? AND head=? AND owner=?)",
      [p.id, ctx.user.id, ds.id, p.result_version, ctx.user.id],
    ],
    [
      "INSERT INTO events (id,owner,dataset_id,operation,created_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM datasets WHERE id=? AND head=? AND owner=?) ON CONFLICT(id) DO NOTHING",
      [
        p.id,
        ctx.user.id,
        ds.id,
        "Изменения подтверждены",
        ctx.now,
        ds.id,
        p.result_version,
        ctx.user.id,
      ],
    ],
  ]);
  if (!r[0].changes) {
    const current = await ctx.store.one(
      "SELECT status FROM proposals WHERE id=? AND owner=?",
      id,
      ctx.user.id,
    );
    if (current?.status === "applied")
      return { version: p.result_version, replayed: true };
    fail(409, "stale_version", "Другой запрос уже изменил таблицу");
  }
  return { version: p.result_version, replayed: false };
}
export async function handleAPI(request, context) {
  const ctx = { now: Date.now(), ...context };
  const requestId = uuid();
  try {
    const url = new URL(request.url),
      path = url.pathname;
    const method = request.method;
    if (path === "/api/health" && method === "GET")
      return json({ status: "ok", service: "datalens", version: "1.0.0" });
    if (path.startsWith("/api/agent/")) {
      await authenticateAgent(request, ctx.env);
      if (method !== "POST") fail(405, "method", "Метод не поддерживается");
      await rateLimit(ctx.store, "agent", 80, 60, ctx.now);
      const data = await readJSON(request, 128 * 1024);
      if (path === "/api/agent/poll")
        return json(await pollAgent(ctx.store, data, ctx.now));
      const match = path.match(/^\/api\/agent\/jobs\/([^/]+)\/complete$/);
      if (match) {
        parse(idSchema, match[1]);
        return json(await completeAgent(ctx.store, match[1], data, ctx.now));
      }
      fail(404, "not_found", "Маршрут не найден");
    }
    if (!ctx.user?.id) fail(401, "authentication_required", "Войдите в сервис");
    await rateLimit(ctx.store, "read:" + ctx.user.id, 300, 60, ctx.now);
    if (!["GET", "HEAD"].includes(method)) {
      await requireCSRF(request, ctx.store, ctx.user.id, ctx.origin, ctx.now);
      await rateLimit(ctx.store, "write:" + ctx.user.id, 60, 60, ctx.now);
      await rateLimit(
        ctx.store,
        "write-day:" + ctx.user.id,
        1000,
        86400,
        ctx.now,
      );
    }
    if (path === "/api/me" && method === "GET") {
      await cleanup(ctx, ctx.user.id, ctx.now);
      return json({
        user: { id: ctx.user.id, name: ctx.user.name || "Пользователь" },
        csrf: await issueCSRF(ctx.store, ctx.user.id, ctx.now),
        limits: LIMITS,
        features: {
          search:
            ctx.env.WEB_SEARCH_ENABLED === "true" &&
            !!ctx.env.BRAVE_SEARCH_API_KEY,
          model_configured: !!ctx.env.AGENT_TOKEN,
        },
        auth_mode: ctx.authMode || "platform",
      });
    }
    if (path === "/api/status" && method === "GET") {
      const agent = await ctx.store.one(
        "SELECT seen_at,model FROM agents WHERE id='primary'",
      );
      const busy = await ctx.store.one(
        "SELECT COUNT(*) AS n FROM jobs WHERE owner=? AND status='leased' AND lease_until>? AND expires_at>?",
        ctx.user.id,
        ctx.now,
        ctx.now,
      );
      return json({
        server: "connected",
        time: ctx.now,
        agent: {
          connected: !!busy.n || (!!agent && ctx.now - agent.seen_at < 45000),
          last_seen: agent?.seen_at || null,
          model: agent?.model || null,
          busy: !!busy.n,
        },
      });
    }
    if (path === "/api/datasets" && method === "GET") {
      const datasets = await ctx.store.all(
        "SELECT * FROM datasets WHERE owner=? ORDER BY updated_at DESC LIMIT 50",
        ctx.user.id,
      );
      return json({ datasets: datasets.map(dsPublic) });
    }
    if (path === "/api/uploads" && method === "POST") {
      await rateLimit(ctx.store, "upload:" + ctx.user.id, 10, 60, ctx.now);
      if (request.headers.get("content-type") !== "application/octet-stream")
        fail(415, "content_type", "Файл нужно передать бинарным телом");
      let name;
      try {
        name = decodeURIComponent(request.headers.get("x-file-name") || "");
      } catch {
        fail(400, "filename_rejected", "Некорректное имя файла");
      }
      safeFilename(name);
      const bytes = await readBytes(request, LIMITS.upload);
      const inspected = ctx.parser
        ? await ctx.parser("inspect", { bytes, name })
        : inspectFile(bytes, name);
      const blob = await putBlob(ctx, ctx.user.id, bytes, ".bin");
      const id = uuid();
      try {
        await ctx.store.run(
          "INSERT INTO uploads (id,owner,blob_key,name,kind,sheets,bytes,expires_at) VALUES (?,?,?,?,?,?,?,?)",
          id,
          ctx.user.id,
          blob.key,
          name,
          inspected.kind,
          JSON.stringify(inspected.sheets),
          blob.bytes,
          ctx.now + 900000,
        );
      } catch (e) {
        await discard(ctx, ctx.user.id, blob.key, blob.bytes);
        throw e;
      }
      return json(
        {
          upload_id: id,
          name,
          sheets: inspected.sheets,
          warning:
            "Не включайте веб-поиск для личных или конфиденциальных данных. Файл уже передан на ваш сервер. ИИ получает только разрешённые данные.",
        },
        201,
      );
    }
    if (path === "/api/datasets" && method === "POST") {
      const input = parse(
        z
          .object({
            upload_id: idSchema,
            sheet: z.string().min(1).max(200),
            title: titleSchema,
          })
          .strict(),
        await readJSON(request),
      );
      const upload = await ctx.store.one(
        "SELECT * FROM uploads WHERE id=? AND owner=? AND expires_at>?",
        input.upload_id,
        ctx.user.id,
        ctx.now,
      );
      if (!upload) fail(404, "not_found", "Загрузка не найдена или истекла");
      const count = await ctx.store.one(
        "SELECT COUNT(*) AS n FROM datasets WHERE owner=?",
        ctx.user.id,
      );
      if (count.n >= 20)
        fail(413, "dataset_limit", "Лимит — 20 таблиц на пользователя");
      const raw = await ctx.blobs.get(upload.blob_key);
      const table = ctx.parser
        ? await ctx.parser("import", {
            bytes: raw,
            kind: upload.kind,
            sheet: input.sheet,
          })
        : importSheet(raw, upload.kind, input.sheet);
      table.rowIds = table.rows.map(() => uuid());
      const data = await putBlob(
          ctx,
          ctx.user.id,
          JSON.stringify(table),
          ".json",
        ),
        id = uuid(),
        version = uuid();
      try {
        await ctx.store.batch([
          [
            "INSERT INTO datasets (id,owner,title,head,policy,policy_revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
            [
              id,
              ctx.user.id,
              input.title,
              version,
              JSON.stringify(emptyPolicy),
              1,
              ctx.now,
              ctx.now,
            ],
          ],
          [
            "INSERT INTO versions (id,dataset_id,owner,blob_key,bytes,row_count,column_count,summary,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
            [
              version,
              id,
              ctx.user.id,
              data.key,
              data.bytes,
              table.rows.length,
              table.headers.length,
              "Исходный файл",
              ctx.now,
            ],
          ],
        ]);
      } catch (e) {
        await discard(ctx, ctx.user.id, data.key, data.bytes);
        throw e;
      }
      await audit(ctx, id, "Импорт таблицы");
      return json(
        { id, version, rows: table.rows.length, columns: table.headers.length },
        201,
      );
    }
    const match = path.match(/^\/api\/datasets\/([^/]+)(?:\/(.*))?$/);
    if (match) {
      const ds = await owned(ctx, match[1]),
        suffix = match[2] || "";
      if (!suffix && method === "GET") {
        const version = url.searchParams.get("version") || ds.head;
        const { table, record } = await getVersion(ctx, ds, version);
        const page = Number(url.searchParams.get("page") || "0");
        if (!Number.isInteger(page) || page < 0 || page > 100000)
          fail(400, "page", "Недопустимая страница");
        return json({
          dataset: dsPublic(ds),
          version,
          summary: record.summary,
          headers: table.headers,
          rows: table.rows.slice(page * 25, (page + 1) * 25),
          total: table.rows.length,
          page,
          page_size: 25,
        });
      }
      if (suffix === "versions" && method === "GET")
        return json({
          versions: await ctx.store.all(
            "SELECT id,summary,row_count,column_count,created_at FROM versions WHERE dataset_id=? AND owner=? ORDER BY created_at DESC,id DESC LIMIT 100",
            ds.id,
            ctx.user.id,
          ),
        });
      if (suffix === "events" && method === "GET")
        return json({
          events: await ctx.store.all(
            "SELECT operation,created_at FROM events WHERE dataset_id=? AND owner=? ORDER BY created_at DESC LIMIT 100",
            ds.id,
            ctx.user.id,
          ),
        });
      if (suffix === "policy" && method === "POST") {
        const input = parse(
          z
            .object({
              expected_revision: z.number().int().min(1),
              model_allowed: z.boolean(),
              internet_allowed: z.boolean(),
              search_columns: z.array(col).max(5),
            })
            .strict(),
          await readJSON(request),
        );
        if (
          input.internet_allowed &&
          (ctx.env.WEB_SEARCH_ENABLED !== "true" ||
            !ctx.env.BRAVE_SEARCH_API_KEY)
        )
          fail(
            503,
            "search_not_configured",
            "Серверный поиск пока не настроен",
          );
        const { table } = await getVersion(ctx, ds, ds.head);
        if (input.search_columns.some((c) => !table.headers.includes(c)))
          fail(400, "column_missing", "Выбран неизвестный столбец");
        const policy = {
          model_allowed: input.model_allowed,
          internet_allowed: input.internet_allowed,
          search_columns: [...new Set(input.search_columns)],
        };
        const r = await ctx.store.run(
          "UPDATE datasets SET policy=?,policy_revision=policy_revision+1 WHERE id=? AND owner=? AND policy_revision=?",
          JSON.stringify(policy),
          ds.id,
          ctx.user.id,
          input.expected_revision,
        );
        if (!r.changes) fail(409, "policy_changed", "Разрешения уже изменены");
        await ctx.store.run(
          "UPDATE jobs SET status='cancelled',payload='{}',result=NULL WHERE dataset_id=? AND owner=? AND status IN ('queued','leased','done')",
          ds.id,
          ctx.user.id,
        );
        await audit(ctx, ds.id, "Настройки доступа изменены");
        return json({ policy, policy_revision: ds.policy_revision + 1 });
      }
      if (suffix === "proposals" && method === "POST") {
        const data = await readJSON(request);
        const input = parse(
          z
            .object({
              base_version: idSchema,
              operations: planSchema.shape.operations,
            })
            .strict(),
          data,
        );
        return json(
          await propose(ctx, ds, input.base_version, {
            operations: input.operations,
          }),
          201,
        );
      }
      const commitMatch = suffix.match(/^proposals\/([^/]+)\/commit$/);
      if (commitMatch && method === "POST") {
        const input = parse(
          z
            .object({ confirmation_token: z.string().regex(/^[a-f0-9]{64}$/) })
            .strict(),
          await readJSON(request),
        );
        return json(
          await commit(ctx, ds, commitMatch[1], input.confirmation_token),
        );
      }
      if (suffix === "restore" && method === "POST") {
        const input = parse(
          z.object({ base_version: idSchema, version: idSchema }).strict(),
          await readJSON(request),
        );
        const { table } = await getVersion(ctx, ds, input.version);
        return json(
          await propose(
            ctx,
            ds,
            input.base_version,
            { restore_version: input.version },
            table,
          ),
          201,
        );
      }
      if (suffix === "export" && method === "GET") {
        const version = url.searchParams.get("version") || ds.head;
        const { table } = await getVersion(ctx, ds, version);
        const format = url.searchParams.get("format") || "csv";
        const result = ctx.parser
          ? await ctx.parser("export", { table, format })
          : exportTable(table, format);
        return new Response(result.bytes, {
          headers: {
            ...secHeaders,
            "Content-Type": result.type,
            "Content-Disposition": `attachment; filename="datalens-result.${format}"`,
            "Content-Security-Policy": "default-src 'none'; sandbox",
          },
        });
      }
      if (suffix === "chat" && method === "POST") {
        if (!ctx.env.AGENT_TOKEN)
          fail(
            503,
            "agent_not_configured",
            "Администратор ещё не настроил подключение к агенту на ПК",
          );
        const input = parse(
          z
            .object({
              prompt: z.string().min(1).max(4000),
              base_version: idSchema,
              history: z
                .array(
                  z
                    .object({
                      role: z.enum(["user", "assistant"]),
                      text: z.string().max(1000),
                    })
                    .strict(),
                )
                .max(4)
                .optional(),
            })
            .strict(),
          await readJSON(request),
        );
        if (!JSON.parse(ds.policy).model_allowed)
          fail(
            403,
            "model_not_allowed",
            "Сначала разрешите передачу схемы таблицы модели на вашем ПК",
          );
        if (input.base_version !== ds.head)
          fail(409, "stale_version", "Таблица изменилась");
        await rateLimit(ctx.store, "model:" + ctx.user.id, 10, 60, ctx.now);
        const { table } = await getVersion(ctx, ds, ds.head);
        const queued = await queueChat(
          ctx.store,
          ds,
          ctx.user.id,
          input.prompt,
          ctx.now,
          input.history || [],
        );
        return json(await queued.save(table.headers), 202);
      }
      if (suffix === "verify" && method === "POST") {
        const input = parse(
          z
            .object({
              base_version: idSchema,
              row: z.number().int().min(0),
              identity_column: col,
              brand_column: col.optional(),
              target_column: col,
              characteristic: z.string().min(1).max(60),
            })
            .strict(),
          await readJSON(request),
        );
        const policy = JSON.parse(ds.policy);
        if (!policy.internet_allowed)
          fail(
            403,
            "internet_not_allowed",
            "Веб-поиск для этой таблицы выключен",
          );
        if (input.base_version !== ds.head)
          fail(409, "stale_version", "Таблица изменилась");
        const { table } = await getVersion(ctx, ds, ds.head);
        const columns = [
          input.identity_column,
          ...(input.brand_column ? [input.brand_column] : []),
        ];
        if (
          columns.some(
            (c) =>
              !policy.search_columns.includes(c) || !table.headers.includes(c),
          )
        )
          fail(
            403,
            "search_column_forbidden",
            "Для поисковых запросов разрешены только явно выбранные столбцы",
          );
        const target = table.headers.indexOf(input.target_column);
        if (target < 0 || input.row >= table.rows.length)
          fail(400, "row_column", "Строка или столбец не найдены");
        const values = columns.map(
          (c) => table.rows[input.row][table.headers.indexOf(c)],
        );
        if (values.some((v) => !v || v.length > 80 || /[\r\n@:/\\]/.test(v)))
          fail(
            400,
            "unsafe_query",
            "Поисковый идентификатор пуст или содержит потенциально личные/служебные данные",
          );
        await rateLimit(ctx.store, "search:" + ctx.user.id, 10, 60, ctx.now);
        const permissionNow = await owned(ctx, ds.id);
        if (
          permissionNow.head !== ds.head ||
          permissionNow.policy_revision !== ds.policy_revision ||
          !JSON.parse(permissionNow.policy).internet_allowed
        )
          fail(
            409,
            "policy_changed",
            "Перед поиском изменились данные или разрешения",
          );
        const sources = await searchEvidence(
          values.join(" ") + " " + input.characteristic,
          ctx.env,
          ctx.fetcher || fetch,
        );
        const evidence = buildConsensus(
          sources,
          input.characteristic,
          values[0],
        );
        const tableCopy = {
          headers: table.headers.slice(),
          rows: table.rows.map((r) => r.slice()),
          rowIds: table.rowIds.slice(),
        };
        if (evidence.value === null) return json({ evidence, proposal: null });
        tableCopy.rows[input.row][target] =
          evidence.value + " " + evidence.unit;
        const fresh = await owned(ctx, ds.id);
        if (
          fresh.head !== ds.head ||
          fresh.policy_revision !== ds.policy_revision
        )
          fail(
            409,
            "policy_changed",
            "Во время поиска изменились данные или разрешения",
          );
        const proposal = await propose(
          ctx,
          ds,
          ds.head,
          {
            verification: {
              row: input.row,
              column: input.target_column,
              evidence,
            },
          },
          tableCopy,
        );
        return json({ evidence, proposal });
      }
    }
    const jobsMatch = path.match(
      /^\/api\/jobs\/([^/]+)(?:\/(preview|cancel))?$/,
    );
    if (jobsMatch) {
      parse(idSchema, jobsMatch[1]);
      const job = await ctx.store.one(
        "SELECT * FROM jobs WHERE id=? AND owner=?",
        jobsMatch[1],
        ctx.user.id,
      );
      if (!job) fail(404, "not_found", "Задание не найдено");
      if (!jobsMatch[2] && method === "GET")
        return json({
          id: job.id,
          status: job.expires_at <= ctx.now ? "expired" : job.status,
          result:
            job.status === "done"
              ? presentModelResult(parse(modelSchema, JSON.parse(job.result)))
              : null,
        });
      if (jobsMatch[2] === "cancel" && method === "POST") {
        await readJSON(request);
        await ctx.store.run(
          "UPDATE jobs SET status='cancelled',payload='{}',result=NULL WHERE id=? AND owner=? AND status IN ('queued','leased','done')",
          job.id,
          ctx.user.id,
        );
        return json({ ok: true });
      }
      if (jobsMatch[2] === "preview" && method === "POST") {
        await readJSON(request);
        if (job.status !== "done" || job.expires_at < ctx.now)
          fail(409, "job_not_ready", "Ответ модели не готов");
        const ds = await owned(ctx, job.dataset_id);
        if (
          ds.policy_revision !== job.policy_revision ||
          !JSON.parse(ds.policy).model_allowed
        )
          fail(409, "policy_changed", "Разрешения изменились");
        const result = presentModelResult(
          parse(modelSchema, JSON.parse(job.result)),
        );
        if (!result.operations.length)
          return json({ message: result.message, proposal: null });
        return json({
          message: result.message,
          proposal: await propose(ctx, ds, job.base_version, {
            operations: result.operations,
          }),
        });
      }
    }
    fail(404, "not_found", "Маршрут не найден");
  } catch (e) {
    if (e instanceof AppError)
      return json(
        { error: { code: e.code, message: e.message }, request_id: requestId },
        e.status,
      );
    console.error(
      JSON.stringify({ request_id: requestId, error: "internal_error" }),
    );
    return json(
      {
        error: {
          code: "internal_error",
          message: "Внутренняя ошибка. Данные не применены.",
        },
        request_id: requestId,
      },
      500,
    );
  }
}
