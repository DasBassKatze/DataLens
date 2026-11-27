import test from "node:test";
import assert from "node:assert/strict";
import { safeSourceURL, readJSON, json } from "../server/security.mjs";
import { searchEvidence, buildConsensus } from "../server/providers.mjs";
import { fixture, body } from "./helpers.mjs";
const verify = (ds) => ({
  base_version: ds.version,
  row: 0,
  identity_column: "Партномер",
  target_column: "Диаметр",
  characteristic: "диаметр",
});
for (const url of [
  "http://example.org",
  "file:///etc/passwd",
  "gopher://127.0.0.1",
  "ftp://example.org",
  "https://127.0.0.1",
  "https://2130706433",
  "https://0177.0.0.1",
  "https://0x7f000001",
  "https://169.254.169.254/latest/meta-data",
  "https://[::1]",
  "https://[::ffff:127.0.0.1]",
  "https://localhost",
  "https://foo.local",
  "https://foo.internal",
  "https://example.org:444",
  "https://user:pass@example.org",
  "javascript:alert(1)",
  "data:text/html,x",
  "https://example.org@127.0.0.1",
  "https://evil.invalid",
])
  test("Reject source URL " + url, () =>
    assert.equal(safeSourceURL(url), null),
  );
test("Public https source accepted as a display-only URL", () =>
  assert.equal(
    safeSourceURL("https://example.org/catalog?a=1"),
    "https://example.org/catalog?a=1",
  ));
test("Web disabled at dataset: ZERO network calls", async () => {
  let calls = 0;
  const f = await fixture({
    env: { WEB_SEARCH_ENABLED: "true", BRAVE_SEARCH_API_KEY: "secret" },
    fetcher: async () => {
      calls++;
      return json({});
    },
  });
  try {
    const ds = await f.seed();
    const r = await f.request(`/datasets/${ds.id}/verify`, {
      method: "POST",
      json: verify(ds),
    });
    assert.equal(r.status, 403);
    assert.equal(calls, 0);
  } finally {
    f.close();
  }
});
test("Web disabled at server: no fetch even with persisted forged policy", async () => {
  let calls = 0;
  const f = await fixture({
    fetcher: async () => {
      calls++;
      return json({});
    },
  });
  try {
    const ds = await f.seed();
    await f.store.run(
      "UPDATE datasets SET policy=? WHERE id=?",
      JSON.stringify({
        internet_allowed: true,
        model_allowed: false,
        search_columns: ["Партномер"],
      }),
      ds.id,
    );
    assert.equal(
      (
        await f.request(`/datasets/${ds.id}/verify`, {
          method: "POST",
          json: verify(ds),
        })
      ).status,
      403,
    );
    assert.equal(calls, 0);
  } finally {
    f.close();
  }
});
test("Non-allowed field cannot be searched", async () => {
  let calls = 0;
  const f = await fixture({
    env: { WEB_SEARCH_ENABLED: "true", BRAVE_SEARCH_API_KEY: "x" },
    fetcher: async () => {
      calls++;
      return json({});
    },
  });
  try {
    const ds = await f.seed();
    await f.request(`/datasets/${ds.id}/policy`, {
      method: "POST",
      json: {
        expected_revision: 1,
        model_allowed: false,
        internet_allowed: true,
        search_columns: ["Бренд"],
      },
    });
    assert.equal(
      (
        await f.request(`/datasets/${ds.id}/verify`, {
          method: "POST",
          json: verify(ds),
        })
      ).status,
      403,
    );
    assert.equal(calls, 0);
  } finally {
    f.close();
  }
});
for (const value of [
  "name@example.org",
  "http://169.254.169.254",
  "123\nSECRET",
  "../../secret",
])
  test(
    "Query rejects sensitive-looking identifier " + JSON.stringify(value),
    async () => {
      let calls = 0;
      const f = await fixture({
        env: { WEB_SEARCH_ENABLED: "true", BRAVE_SEARCH_API_KEY: "x" },
        fetcher: async () => {
          calls++;
          return json({});
        },
      });
      try {
        const ds = await f.seed('Партномер;Диаметр\n"' + value + '";280');
        await f.request(`/datasets/${ds.id}/policy`, {
          method: "POST",
          json: {
            expected_revision: 1,
            model_allowed: false,
            internet_allowed: true,
            search_columns: ["Партномер"],
          },
        });
        assert.equal(
          (
            await f.request(`/datasets/${ds.id}/verify`, {
              method: "POST",
              json: verify(ds),
            })
          ).status,
          400,
        );
        assert.equal(calls, 0);
      } finally {
        f.close();
      }
    },
  );
test("Search calls only fixed API endpoint, no returned source URL is fetched", async () => {
  const urls = [];
  const env = { WEB_SEARCH_ENABLED: "true", BRAVE_SEARCH_API_KEY: "secret" };
  const result = await searchEvidence("part", env, async (url, options) => {
    urls.push(url);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["X-Subscription-Token"], "secret");
    return json({
      web: {
        results: [
          { url: "https://example.org/a", title: "A", description: "text" },
          { url: "https://169.254.169.254/a", description: "bad" },
          { url: "https://example.org/b", description: "copy" },
        ],
      },
    });
  });
  assert.equal(urls.length, 1);
  assert.equal(new URL(urls[0]).hostname, "api.search.brave.com");
  assert.equal(result.length, 1);
});
test("Provider failure response does not leak secret body", async () => {
  await assert.rejects(
    searchEvidence(
      "p",
      { WEB_SEARCH_ENABLED: "true", BRAVE_SEARCH_API_KEY: "secret" },
      async () => new Response("secret-private-debug", { status: 500 }),
    ),
    (e) => !e.message.includes("secret-private-debug"),
  );
});
for (const [name, values, expected] of [
  ["agreement", [280, 280, 300], "280"],
  ["conflict", [280, 300], null],
  ["single source", [280], null],
  ["tie", [280, 280, 300, 300], null],
])
  test("Consensus " + name, () => {
    const sources = values.map((v, i) => ({
      url: `https://catalog${i}.com`,
      domain: `catalog${i}.com`,
      excerpt: `00123 диаметр: ${v} мм`,
    }));
    assert.equal(buildConsensus(sources, "диаметр", "00123").value, expected);
  });
test("Consensus unit normalization", () => {
  const a = [
    { excerpt: "00123 диаметр: 28 см" },
    { excerpt: "00123 диаметр: 280 мм" },
  ];
  assert.equal(buildConsensus(a, "диаметр", "00123").value, "280");
});
test("Wrong part number never produces a candidate", () =>
  assert.equal(
    buildConsensus(
      [
        { excerpt: "other диаметр: 280 мм" },
        { excerpt: "other диаметр: 280 мм" },
      ],
      "диаметр",
      "00123",
    ).value,
    null,
  ));
for (const key of ["__proto__", "constructor", "prototype"])
  test("JSON prototype pollution blocked " + key, async () => {
    const r = new Request("https://a", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: `{"${key}":{"polluted":true}}`,
    });
    await assert.rejects(readJSON(r));
    assert.equal({}.polluted, undefined);
  });
test("Malformed JSON rejected without stack trace", async () => {
  const f = await fixture();
  try {
    const r = await f.request("/datasets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid",
    });
    const d = await r.json();
    assert.equal(r.status, 400);
    assert.ok(!JSON.stringify(d).includes("at "));
  } finally {
    f.close();
  }
});
test("Unexpected database error is sanitized", async () => {
  const f = await fixture();
  try {
    const request = f.request;
    await f.store.run("DROP TABLE datasets");
    const r = await request("/datasets");
    const d = await r.json();
    assert.equal(r.status, 500);
    assert.ok(!JSON.stringify(d).includes("SQLite"));
    assert.ok(!JSON.stringify(d).includes("SELECT"));
  } finally {
    f.close();
  }
});
test("Fuzz malformed plans (200 deterministic generated cases) do not mutate data", async () => {
  const { applyPlan } = await import("../server/plans.mjs");
  const values = [
    null,
    0,
    true,
    "exec",
    {},
    [],
    { __proto__: "x" },
    "${process.env.SECRET}",
    "<script>",
  ];
  for (let i = 0; i < 200; i++) {
    const t = { headers: ["a"], rows: [["x"]], rowIds: ["id"] };
    assert.throws(() =>
      applyPlan(t, {
        operations: [
          {
            op: "execute-" + i,
            column: values[i % values.length],
            payload: values[(i + 1) % values.length],
          },
        ],
      }),
    );
    assert.deepEqual(t.rows, [["x"]]);
  }
});
test("Revoking internet permission immediately before egress blocks request", async () => {
  let calls = 0;
  const f = await fixture({
    env: { WEB_SEARCH_ENABLED: "true", BRAVE_SEARCH_API_KEY: "x" },
    fetcher: async () => {
      calls++;
      return json({ web: { results: [] } });
    },
  });
  try {
    const ds = await f.seed();
    await f.request(`/datasets/${ds.id}/policy`, {
      method: "POST",
      json: {
        expected_revision: 1,
        model_allowed: false,
        internet_allowed: true,
        search_columns: ["Партномер"],
      },
    });
    const original = f.store.run.bind(f.store);
    const { digest } = await import("../server/security.mjs");
    const bucket = Math.floor(f.now / 60000);
    const key = await digest("search:alice:" + bucket);
    f.store.run = async (sql, ...args) => {
      const r = await original(sql, ...args);
      if (sql.startsWith("INSERT INTO rate_buckets") && args[0] === key)
        await original(
          "UPDATE datasets SET policy_revision=policy_revision+1,policy=? WHERE id=?",
          JSON.stringify({
            internet_allowed: false,
            model_allowed: false,
            search_columns: [],
          }),
          ds.id,
        );
      return r;
    };
    const r = await f.request(`/datasets/${ds.id}/verify`, {
      method: "POST",
      json: verify(ds),
    });
    assert.equal(r.status, 409);
    assert.equal(calls, 0);
  } finally {
    f.close();
  }
});
test("Non-finite web measurements are ignored", () => {
  const s = [
    { excerpt: "00123 диаметр: " + "9".repeat(400) + " мм" },
    { excerpt: "00123 диаметр: " + "9".repeat(400) + " мм" },
  ];
  assert.equal(buildConsensus(s, "диаметр", "00123").value, null);
});
