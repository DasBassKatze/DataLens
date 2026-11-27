import { SQLiteStore } from "../server/storage-node.mjs";
import { migrate } from "../server/node.mjs";
import { handleAPI } from "../server/api.mjs";
import { issueCSRF } from "../server/security.mjs";
export class MemoryBlobs {
  constructor() {
    this.data = new Map();
  }
  async put(k, v) {
    this.data.set(k, new Uint8Array(v));
  }
  async get(k) {
    if (!this.data.has(k)) throw Error("Missing");
    return this.data.get(k);
  }
  async delete(k) {
    this.data.delete(k);
  }
}
export async function fixture(options = {}) {
  const store = new SQLiteStore();
  await migrate(store);
  const blobs = new MemoryBlobs(),
    user = { id: "alice", name: "Alice" },
    origin = "https://datalens.example",
    now = 1800000000000;
  const env = {
    AGENT_TOKEN: "a".repeat(64),
    WEB_SEARCH_ENABLED: "false",
    ...options.env,
  };
  let owner = user;
  let time = now;
  let csrf = await issueCSRF(store, user.id, now);
  const ctx = () => ({
    store,
    blobs,
    user: owner,
    origin,
    env,
    now: time,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
  });
  const request = async (path, opts = {}) => {
    const method = opts.method || "GET";
    const headers = new Headers(opts.headers);
    if (!["GET", "HEAD"].includes(method)) {
      if (!headers.has("Origin")) headers.set("Origin", origin);
      if (!headers.has("X-CSRF-Token")) headers.set("X-CSRF-Token", csrf);
    }
    let body = opts.body;
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      headers.set("Content-Type", "application/json");
    }
    return handleAPI(
      new Request(origin + "/api" + path, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        ...(opts.duplex ? { duplex: "half" } : {}),
      }),
      ctx(),
    );
  };
  return {
    store,
    blobs,
    env,
    ctx,
    request,
    now,
    async switchUser(id) {
      owner = id ? { id, name: id } : null;
      csrf = id ? await issueCSRF(store, id, time) : "";
    },
    tick(ms) {
      time += ms;
    },
    async upload(bytes, name = "test.csv") {
      const response = await request("/uploads", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(name),
        },
        body: bytes,
      });
      return { response, result: await response.json() };
    },
    async seed(
      content = "Партномер;Диаметр;Бренд\n00123;280;Bosch\n00456;300;TRW\n00456;300;TRW",
    ) {
      const { response, result } = await this.upload(content);
      if (response.status !== 201) throw Error(JSON.stringify(result));
      const r = await request("/datasets", {
        method: "POST",
        json: {
          upload_id: result.upload_id,
          sheet: "Таблица",
          title: "Каталог",
        },
      });
      const d = await r.json();
      if (r.status !== 201) throw Error(JSON.stringify(d));
      return d;
    },
    close() {
      store.close();
    },
  };
}
export async function body(response) {
  return { status: response.status, data: await response.json() };
}
