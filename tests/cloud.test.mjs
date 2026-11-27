import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { D1Store, R2Blobs } from "../server/storage-cloud.mjs";
import { handleAPI } from "../server/api.mjs";
import { issueCSRF } from "../server/security.mjs";
test(
  "Actual D1/R2 emulator: import, proposal CAS, replay protection and owner boundary",
  { timeout: 20000 },
  async () => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "test",
        modules: true,
        script: 'export default {fetch(){return new Response("ok")}}',
        compatibilityDate: "2026-11-17",
        d1Databases: ["DB"],
        r2Buckets: ["BUCKET"],
        cf: false,
      }),
    );
    try {
      const db = await mf.getD1Database("DB", "test");
      for (const file of (await readdir("drizzle"))
        .filter((f) => f.endsWith(".sql"))
        .sort())
        for (const sql of (await readFile("drizzle/" + file, "utf8"))
          .split("--> statement-breakpoint")
          .map((s) => s.trim())
          .filter(Boolean))
          await db.prepare(sql).run();
      const store = new D1Store(db),
        blobs = new R2Blobs(await mf.getR2Bucket("BUCKET", "test")),
        origin = "https://datalens.example",
        user = { id: "alice" },
        env = {};
      const csrf = await issueCSRF(store, user.id);
      const req = (path, opts = {}) => {
        const headers = {
          Origin: origin,
          "X-CSRF-Token": csrf,
          ...opts.headers,
        };
        let body = opts.body;
        if (opts.json !== undefined) {
          body = JSON.stringify(opts.json);
          headers["Content-Type"] = "application/json";
        }
        return handleAPI(
          new Request(origin + "/api" + path, {
            method: opts.method || "GET",
            headers,
            ...(body !== undefined ? { body } : {}),
          }),
          { store, blobs, origin, user, env },
        );
      };
      const uploaded = await req("/uploads", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": "cloud.csv",
        },
        body: "sku,size\n001,280",
      });
      assert.equal(uploaded.status, 201);
      const upload = await uploaded.json();
      const created = await req("/datasets", {
        method: "POST",
        json: { upload_id: upload.upload_id, sheet: "Таблица", title: "Cloud" },
      });
      assert.equal(created.status, 201);
      const ds = await created.json();
      const prop = await req(`/datasets/${ds.id}/proposals`, {
        method: "POST",
        json: {
          base_version: ds.version,
          operations: [{ op: "append", rows: [{ sku: "002", size: "300" }] }],
        },
      });
      assert.equal(prop.status, 201);
      const p = await prop.json();
      const accepted = await req(
        `/datasets/${ds.id}/proposals/${p.id}/commit`,
        { method: "POST", json: { confirmation_token: p.confirmation_token } },
      );
      assert.equal(accepted.status, 200);
      const replay = await req(`/datasets/${ds.id}/proposals/${p.id}/commit`, {
        method: "POST",
        json: { confirmation_token: p.confirmation_token },
      });
      assert.equal((await replay.json()).replayed, true);
      const data = await (await req("/datasets/" + ds.id)).json();
      assert.equal(data.total, 2);
      const foreign = await handleAPI(
        new Request(origin + "/api/datasets/" + ds.id),
        { store, blobs, origin, user: { id: "bob" }, env },
      );
      assert.equal(foreign.status, 404);
    } finally {
      await mf.dispose();
    }
  },
);
