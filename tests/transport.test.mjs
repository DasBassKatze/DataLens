import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../server/node.mjs";
const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
test(
  "Real Python connector → HTTP backend → mock Ollama → validated preview → explicit commit",
  { timeout: 20000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "datalens-agent-"));
    let app, child, ollama;
    try {
      const reserve = http.createServer();
      await listen(reserve);
      const port = reserve.address().port;
      await new Promise((r) => reserve.close(r));
      const origin = "http://127.0.0.1:" + port;
      const secret = "a".repeat(64);
      app = await createServer({
        APP_ORIGIN: origin,
        DATA_DIR: dir,
        ADMIN_PASSWORD: "transport-test-password-123",
        AGENT_TOKEN: secret,
      });
      await new Promise((r) => app.server.listen(port, "127.0.0.1", r));
      let cookie = "",
        csrf = "";
      const req = async (path, opts = {}) => {
        const h = {
          Origin: origin,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
          ...opts.headers,
        };
        let b = opts.body;
        if (opts.json !== undefined) {
          b = JSON.stringify(opts.json);
          h["Content-Type"] = "application/json";
        }
        return fetch(origin + "/api" + path, {
          method: opts.method || "GET",
          headers: h,
          ...(b !== undefined ? { body: b } : {}),
        });
      };
      const login = await req("/auth/login", {
        method: "POST",
        json: { username: "admin", password: "transport-test-password-123" },
      });
      assert.equal(login.status, 200);
      cookie = login.headers.get("set-cookie").split(";")[0];
      csrf = (await (await req("/me")).json()).csrf;
      const upload = await (
        await req("/uploads", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-File-Name": "transport.csv",
          },
          body: "sku,size\n001,280\n002,100",
        })
      ).json();
      const ds = await (
        await req("/datasets", {
          method: "POST",
          json: {
            upload_id: upload.upload_id,
            sheet: "Таблица",
            title: "Transport",
          },
        })
      ).json();
      await req(`/datasets/${ds.id}/policy`, {
        method: "POST",
        json: {
          expected_revision: 1,
          model_allowed: true,
          internet_allowed: false,
          search_columns: [],
        },
      });
      const task = await (
        await req(`/datasets/${ds.id}/chat`, {
          method: "POST",
          json: { base_version: ds.version, prompt: "Sort by size ascending" },
        })
      ).json();
      let called = 0;
      ollama = http.createServer(async (r, res) => {
        const chunks = [];
        for await (const c of r) chunks.push(c);
        const payload = JSON.parse(Buffer.concat(chunks));
        assert.equal(r.url, "/api/chat");
        assert.equal(payload.model, "qwen3.5:9b-q4_K_M");
        assert.equal(payload.tools, undefined);
        assert.equal(payload.options.num_ctx, 8192);
        assert.ok(!JSON.stringify(payload.messages).includes("280"));
        called++;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                message: "Sort proposed",
                operations: [
                  {
                    op: "sort",
                    column: "size",
                    direction: "asc",
                    numeric: true,
                  },
                ],
              }),
            },
          }),
        );
      });
      await listen(ollama);
      let logs = "";
      child = spawn(
        "python3",
        [
          "agent/agent.py",
          "--server",
          origin,
          "--ollama",
          "http://127.0.0.1:" + ollama.address().port,
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            AGENT_TOKEN: secret,
            MODEL_NAME: "qwen3.5:9b-q4_K_M",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      child.stdout.on("data", (b) => (logs += b.toString()));
      child.stderr.on("data", (b) => (logs += b.toString()));
      let state;
      for (let i = 0; i < 100; i++) {
        state = await (await req("/jobs/" + task.job_id)).json();
        if (state.status === "done" || state.status === "failed") break;
        await wait(100);
      }
      assert.equal(state.status, "done");
      assert.equal(called, 1);
      assert.ok(!logs.includes(secret));
      assert.ok(!logs.includes("Sort by size"));
      const before = await (await req("/datasets/" + ds.id)).json();
      assert.equal(before.rows[0][0], "001");
      const preview = await (
        await req("/jobs/" + task.job_id + "/preview", {
          method: "POST",
          json: {},
        })
      ).json();
      assert.ok(preview.proposal.requires_confirmation);
      const accepted = await req(
        `/datasets/${ds.id}/proposals/${preview.proposal.id}/commit`,
        {
          method: "POST",
          json: { confirmation_token: preview.proposal.confirmation_token },
        },
      );
      assert.equal(accepted.status, 200);
      const after = await (await req("/datasets/" + ds.id)).json();
      assert.equal(after.rows[0][0], "002");
      const status = await (await req("/status")).json();
      assert.equal(status.agent.connected, true);
    } finally {
      if (child) {
        child.kill("SIGTERM");
        await new Promise((r) => child.once("exit", r));
      }
      if (ollama) await new Promise((r) => ollama.close(r));
      if (app) await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
