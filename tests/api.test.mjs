import test from "node:test";
import assert from "node:assert/strict";
import { fixture, body } from "./helpers.mjs";
import { LIMITS } from "../server/security.mjs";
const edit = {
  op: "update",
  column: "Диаметр",
  where: { column: "Партномер", equals: "00123" },
  value: "320",
};
const proposal = async (f, ds, operations = [edit]) =>
  body(
    await f.request(`/datasets/${ds.id}/proposals`, {
      method: "POST",
      json: { base_version: ds.version, operations },
    }),
  );
const commit = async (f, ds, p, token = p.confirmation_token) =>
  body(
    await f.request(`/datasets/${ds.id}/proposals/${p.id}/commit`, {
      method: "POST",
      json: { confirmation_token: token },
    }),
  );
test("Full pipeline: upload, preview, confirm, pagination, version, all export formats", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const p = await proposal(f, ds);
    assert.equal(p.status, 201);
    assert.equal(p.data.diff.changed_cells, 1);
    let r = await body(await f.request("/datasets/" + ds.id));
    assert.equal(r.data.rows[0][1], "280");
    const applied = await commit(f, ds, p.data);
    assert.equal(applied.status, 200);
    r = await body(await f.request("/datasets/" + ds.id));
    assert.equal(r.data.rows[0][1], "320");
    const old = await body(
      await f.request(`/datasets/${ds.id}?version=${ds.version}`),
    );
    assert.equal(old.data.rows[0][1], "280");
    for (const format of ["csv", "json", "xlsx"]) {
      const response = await f.request(
        `/datasets/${ds.id}/export?format=${format}`,
      );
      assert.equal(response.status, 200);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
      assert.ok(
        response.headers.get("content-disposition").includes("." + format),
      );
    }
    const versions = await body(await f.request(`/datasets/${ds.id}/versions`));
    assert.equal(versions.data.versions.length, 2);
  } finally {
    f.close();
  }
});
test("Append confirmation replay never duplicates data", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const p = await proposal(f, ds, [
      { op: "append", rows: [{ Партномер: "00999" }] },
    ]);
    const a = await commit(f, ds, p.data),
      b = await commit(f, ds, p.data);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(b.data.replayed, true);
    assert.equal(a.data.version, b.data.version);
    assert.equal(
      (await body(await f.request("/datasets/" + ds.id))).data.total,
      4,
    );
  } finally {
    f.close();
  }
});
test("Concurrent confirmations: exactly one wins, one conflicts", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const a = await proposal(f, ds),
      b = await proposal(f, ds, [{ ...edit, value: "400" }]);
    const results = await Promise.all([
      commit(f, ds, a.data),
      commit(f, ds, b.data),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(
      (await body(await f.request(`/datasets/${ds.id}/versions`))).data.versions
        .length,
      2,
    );
  } finally {
    f.close();
  }
});
test("Wrong confirmation token cannot commit", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const p = await proposal(f, ds);
    assert.equal((await commit(f, ds, p.data, "b".repeat(64))).status, 403);
    assert.equal(
      (await body(await f.request("/datasets/" + ds.id))).data.rows[0][1],
      "280",
    );
  } finally {
    f.close();
  }
});
test("Expired confirmation cannot commit", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const p = await proposal(f, ds);
    f.tick(900001);
    assert.equal((await commit(f, ds, p.data)).status, 410);
  } finally {
    f.close();
  }
});
test("Policy revision invalidates pending confirmation", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed(),
      p = await proposal(f, ds);
    await f.request(`/datasets/${ds.id}/policy`, {
      method: "POST",
      json: {
        expected_revision: 1,
        model_allowed: true,
        internet_allowed: false,
        search_columns: [],
      },
    });
    assert.equal((await commit(f, ds, p.data)).status, 409);
  } finally {
    f.close();
  }
});
test("Restore is itself a confirmed proposal", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed(),
      p = await proposal(f, ds);
    const applied = await commit(f, ds, p.data);
    const r = await body(
      await f.request(`/datasets/${ds.id}/restore`, {
        method: "POST",
        json: { base_version: applied.data.version, version: ds.version },
      }),
    );
    assert.equal(r.status, 201);
    assert.equal(
      (await body(await f.request("/datasets/" + ds.id))).data.rows[0][1],
      "320",
    );
    await commit(f, ds, r.data);
    assert.equal(
      (await body(await f.request("/datasets/" + ds.id))).data.rows[0][1],
      "280",
    );
  } finally {
    f.close();
  }
});
for (const suffix of [
  "",
  "/versions",
  "/events",
  "/export",
  "/export?format=json",
])
  test("IDOR read " + suffix, async () => {
    const f = await fixture();
    try {
      const ds = await f.seed();
      await f.switchUser("bob");
      assert.equal(
        (await f.request("/datasets/" + ds.id + suffix)).status,
        404,
      );
    } finally {
      f.close();
    }
  });
test("IDOR upload token cannot import another owner file", async () => {
  const f = await fixture();
  try {
    const { result } = await f.upload("a\nx");
    await f.switchUser("bob");
    const r = await f.request("/datasets", {
      method: "POST",
      json: { upload_id: result.upload_id, sheet: "Таблица", title: "x" },
    });
    assert.equal(r.status, 404);
  } finally {
    f.close();
  }
});
for (const action of ["propose", "commit", "policy", "restore"])
  test("IDOR write " + action, async () => {
    const f = await fixture();
    try {
      const ds = await f.seed(),
        p = await proposal(f, ds);
      await f.switchUser("bob");
      const r =
        action === "propose"
          ? await proposal(f, ds)
          : action === "commit"
            ? await commit(f, ds, p.data)
            : await body(
                await f.request(`/datasets/${ds.id}/${action}`, {
                  method: "POST",
                  json:
                    action === "policy"
                      ? {
                          expected_revision: 1,
                          model_allowed: true,
                          internet_allowed: false,
                          search_columns: [],
                        }
                      : { base_version: ds.version, version: ds.version },
                }),
              );
      assert.equal(r.status, 404);
    } finally {
      f.close();
    }
  });
for (const suffix of ["", "/me", "/datasets", "/status"])
  test("Unauthenticated access " + suffix, async () => {
    const f = await fixture();
    try {
      await f.switchUser(null);
      assert.equal((await f.request(suffix)).status, 401);
    } finally {
      f.close();
    }
  });
for (const [label, headers] of [
  ["missing token", { "X-CSRF-Token": "" }],
  ["forged token", { "X-CSRF-Token": "a".repeat(64) }],
  ["null origin", { Origin: "null" }],
  ["foreign origin", { Origin: "https://evil.example" }],
  ["prefix domain", { Origin: "https://datalens.example.evil.test" }],
  ["wrong scheme", { Origin: "http://datalens.example" }],
  ["fetch metadata", { "Sec-Fetch-Site": "cross-site" }],
])
  test("CSRF reject " + label, async () => {
    const f = await fixture();
    try {
      const r = await f.request("/datasets", {
        method: "POST",
        headers,
        json: {},
      });
      assert.equal(r.status, 403);
    } finally {
      f.close();
    }
  });
test("CSRF token from another principal is rejected", async () => {
  const f = await fixture();
  try {
    const me = await body(await f.request("/me"));
    await f.switchUser("bob");
    const r = await f.request("/datasets", {
      method: "POST",
      headers: { "X-CSRF-Token": me.data.csrf },
      json: {},
    });
    assert.equal(r.status, 403);
  } finally {
    f.close();
  }
});
test("CSRF token expiry enforced", async () => {
  const f = await fixture();
  try {
    f.tick(3600001);
    assert.equal(
      (await f.request("/datasets", { method: "POST", json: {} })).status,
      403,
    );
  } finally {
    f.close();
  }
});
for (const filename of [
  "../x.csv",
  "x/y.csv",
  "x\\y.csv",
  "x.csv:evil",
  "x.csv\r\nHeader: x",
  "shell.php",
  "x.xlsm",
  "file.svg",
  "x.xlsx.exe",
])
  test("Reject filename " + JSON.stringify(filename), async () => {
    const f = await fixture();
    try {
      const { response } = await f.upload("a\nb", filename);
      assert.ok([400, 415].includes(response.status));
    } finally {
      f.close();
    }
  });
for (const id of [
  "x' OR 1=1--",
  "../etc/passwd",
  "constructor",
  "00000000-0000-4000-8000-000000000000%27",
  "not-a-uuid",
])
  test("Reject ID injection " + id, async () => {
    const f = await fixture();
    try {
      const r = await f.request("/datasets/" + encodeURIComponent(id));
      assert.ok([400, 404].includes(r.status));
      assert.equal((await f.request("/datasets")).status, 200);
    } finally {
      f.close();
    }
  });
test("Unknown plan fields cannot escalate permissions", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const r = await f.request(`/datasets/${ds.id}/proposals`, {
      method: "POST",
      json: {
        base_version: ds.version,
        operations: [edit],
        internet_allowed: true,
      },
    });
    assert.equal(r.status, 400);
  } finally {
    f.close();
  }
});
test("Persistent XSS payload is returned as JSON data, with nosniff and no cache", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed('name\n"<img src=x onerror=alert(1)>"');
    const r = await f.request("/datasets/" + ds.id);
    assert.equal(r.status, 200);
    assert.equal(
      r.headers.get("content-type"),
      "application/json; charset=utf-8",
    );
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal((await r.json()).rows[0][0], "<img src=x onerror=alert(1)>");
  } finally {
    f.close();
  }
});
test("No CORS wildcard or credentials headers", async () => {
  const f = await fixture();
  try {
    const r = await f.request("/me");
    assert.equal(r.headers.get("access-control-allow-origin"), null);
    assert.equal(r.headers.get("access-control-allow-credentials"), null);
  } finally {
    f.close();
  }
});
test("Oversized streaming request rejected without Content-Length", async () => {
  const f = await fixture();
  try {
    const body = new ReadableStream({
      start(c) {
        for (let i = 0; i < 6; i++) c.enqueue(new Uint8Array(1024 * 1024));
        c.close();
      },
    });
    const r = await f.request("/uploads", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": "a.csv",
      },
      body,
      duplex: true,
    });
    assert.equal(r.status, 413);
  } finally {
    f.close();
  }
});
test("Declared oversized Content-Length rejected", async () => {
  const f = await fixture();
  try {
    const r = await f.request("/uploads", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-File-Name": "a.csv",
        "Content-Length": String(LIMITS.upload + 1),
      },
      body: "x",
    });
    assert.equal(r.status, 413);
  } finally {
    f.close();
  }
});
test("Storage quota blocks persistence", async () => {
  const f = await fixture();
  try {
    await f.store.run(
      "INSERT INTO quotas (owner,bytes) VALUES (?,?)",
      "alice",
      LIMITS.quota,
    );
    const r = await f.upload("a\nb");
    assert.equal(r.response.status, 413);
    assert.equal(f.blobs.data.size, 0);
  } finally {
    f.close();
  }
});
test("Rate limiter returns 429 for upload bursts", async () => {
  const f = await fixture();
  try {
    let response;
    for (let i = 0; i < 11; i++) response = (await f.upload("a\nb")).response;
    assert.equal(response.status, 429);
  } finally {
    f.close();
  }
});
for (const page of ["-1", "0.5", "NaN", "Infinity", "100001"])
  test("Invalid pagination " + page, async () => {
    const f = await fixture();
    try {
      const ds = await f.seed();
      assert.equal(
        (await f.request(`/datasets/${ds.id}?page=${page}`)).status,
        400,
      );
    } finally {
      f.close();
    }
  });
test("Expired raw uploads are removed and quota reclaimed", async () => {
  const f = await fixture();
  try {
    await f.upload("a\nb");
    assert.equal(f.blobs.data.size, 1);
    f.tick(900001);
    await f.request("/me");
    assert.equal(f.blobs.data.size, 0);
    assert.equal(
      (await f.store.one("SELECT bytes FROM quotas WHERE owner=?", "alice"))
        .bytes,
      0,
    );
  } finally {
    f.close();
  }
});
test("Audit log never records cell contents or prompts", async () => {
  const f = await fixture();
  try {
    const ds = await f.seed();
    const p = await proposal(f, ds, [{ ...edit, value: "TOPSECRET" }]);
    await commit(f, ds, p.data);
    const events = await body(await f.request(`/datasets/${ds.id}/events`));
    assert.ok(!JSON.stringify(events).includes("TOPSECRET"));
  } finally {
    f.close();
  }
});
