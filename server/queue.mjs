import { z } from "zod";
import { digest, equal, token, uuid, parse, fail } from "./security.mjs";
import { modelSchema, makePlannerPayload } from "./plans.mjs";
export async function authenticateAgent(request, env) {
  if (!env.AGENT_TOKEN || env.AGENT_TOKEN.length < 64)
    fail(503, "agent_not_configured", "Агент модели не настроен");
  const value = request.headers.get("authorization") || "";
  if (!equal(await digest(value), await digest("Bearer " + env.AGENT_TOKEN)))
    fail(401, "agent_auth", "Неверный токен агента");
}
export async function queueChat(
  store,
  dataset,
  owner,
  prompt,
  now = Date.now(),
  history = [],
) {
  const pending = await store.one(
    "SELECT COUNT(*) AS n FROM jobs WHERE owner=? AND status IN ('queued','leased') AND expires_at>?",
    owner,
    now,
  );
  if (pending.n >= 3)
    fail(429, "queue_limit", "Уже ожидают выполнения три задания");
  const id = uuid();
  return {
    id,
    save: async (headers) => {
      const payload = makePlannerPayload(headers, prompt, history);
      const inserted = await store.run(
        "INSERT INTO jobs (id,owner,dataset_id,base_version,policy_revision,payload,result,status,lease_hash,lease_until,attempts,expires_at,created_at) SELECT ?,?,?,?,?,?,NULL,?,NULL,NULL,0,?,? WHERE (SELECT COUNT(*) FROM jobs WHERE owner=? AND status IN ('queued','leased') AND expires_at>?)<3 AND EXISTS (SELECT 1 FROM datasets WHERE id=? AND owner=? AND head=? AND policy_revision=? AND json_extract(policy,'$.model_allowed')=1)",
        id,
        owner,
        dataset.id,
        dataset.head,
        dataset.policy_revision,
        JSON.stringify(payload),
        "queued",
        now + 20 * 60 * 1000,
        now,
        owner,
        now,
        dataset.id,
        owner,
        dataset.head,
        dataset.policy_revision,
      );
      if (!inserted.changes)
        fail(
          409,
          "queue_changed",
          "Изменились разрешения, версия или очередь уже заполнена",
        );
      return { job_id: id, status: "queued" };
    },
  };
}
export async function pollAgent(store, body, now = Date.now()) {
  const input = parse(
    z
      .object({
        model: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-zA-Z0-9_.:/-]+$/),
      })
      .strict(),
    body,
  );
  await store.run(
    "INSERT INTO agents (id,seen_at,model) VALUES ('primary',?,?) ON CONFLICT(id) DO UPDATE SET seen_at=excluded.seen_at,model=excluded.model",
    now,
    input.model,
  );
  await store.run(
    "UPDATE jobs SET status='expired',payload='{}',result=NULL WHERE expires_at<=? AND status IN ('queued','leased')",
    now,
  );
  const job = await store.one(
    "SELECT * FROM jobs WHERE expires_at>? AND attempts<2 AND (status='queued' OR (status='leased' AND lease_until<?)) ORDER BY created_at LIMIT 1",
    now,
    now,
  );
  if (!job) return { job: null };
  const dataset = await store.one(
    "SELECT head,policy,policy_revision FROM datasets WHERE id=? AND owner=?",
    job.dataset_id,
    job.owner,
  );
  if (
    !dataset ||
    !JSON.parse(dataset.policy).model_allowed ||
    dataset.head !== job.base_version ||
    dataset.policy_revision !== job.policy_revision
  ) {
    await store.run(
      "UPDATE jobs SET status='cancelled',payload='{}' WHERE id=?",
      job.id,
    );
    return { job: null };
  }
  const lease = token();
  const changed = await store.run(
    "UPDATE jobs SET status='leased',lease_hash=?,lease_until=?,attempts=attempts+1 WHERE id=? AND expires_at>? AND attempts<2 AND (status='queued' OR (status='leased' AND lease_until<?)) AND EXISTS (SELECT 1 FROM datasets d WHERE d.id=jobs.dataset_id AND d.owner=jobs.owner AND d.head=jobs.base_version AND d.policy_revision=jobs.policy_revision AND json_extract(d.policy,'$.model_allowed')=1)",
    await digest(lease),
    now + 240000,
    job.id,
    now,
    now,
  );
  if (!changed.changes) return { job: null };
  return { job: { id: job.id, lease, ...JSON.parse(job.payload) } };
}
export async function completeAgent(store, id, body, now = Date.now()) {
  const input = parse(
    z
      .object({
        lease: z.string().regex(/^[a-f0-9]{64}$/),
        output: z.unknown().optional(),
        error: z
          .enum(["model_unavailable", "invalid_output", "inference_failed"])
          .optional(),
      })
      .strict(),
    body,
  );
  const job = await store.one("SELECT * FROM jobs WHERE id=?", id);
  if (
    !job ||
    job.status !== "leased" ||
    job.lease_until < now ||
    job.expires_at < now ||
    !equal(job.lease_hash, await digest(input.lease))
  )
    fail(409, "lease_invalid", "Задание или аренда недействительны");
  const ds = await store.one(
    "SELECT head,policy,policy_revision FROM datasets WHERE id=? AND owner=?",
    job.dataset_id,
    job.owner,
  );
  if (
    !ds ||
    !JSON.parse(ds.policy).model_allowed ||
    ds.head !== job.base_version ||
    ds.policy_revision !== job.policy_revision
  ) {
    await store.run(
      "UPDATE jobs SET status='cancelled',payload='{}' WHERE id=?",
      id,
    );
    fail(409, "job_cancelled", "Разрешение отозвано или версия изменилась");
  }
  let result;
  if (input.error) result = { error: input.error };
  else result = parse(modelSchema, input.output);
  const r = await store.run(
    "UPDATE jobs SET status=?,result=?,payload='{}',lease_hash=NULL WHERE id=? AND status='leased' AND lease_hash=? AND lease_until>?",
    input.error ? "failed" : "done",
    JSON.stringify(result),
    id,
    job.lease_hash,
    now,
  );
  if (!r.changes) fail(409, "lease_invalid", "Аренда уже использована");
  return { ok: true };
}
