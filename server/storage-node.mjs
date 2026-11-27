import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
export class SQLiteStore {
  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
    );
  }
  async one(sql, ...args) {
    return this.db.prepare(sql).get(...args) || null;
  }
  async all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }
  async run(sql, ...args) {
    const r = this.db.prepare(sql).run(...args);
    return { changes: Number(r.changes) };
  }
  async batch(statements) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const results = statements.map(([sql, args = []]) => {
        const r = this.db.prepare(sql).run(...args);
        return { changes: Number(r.changes) };
      });
      this.db.exec("COMMIT");
      return results;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  close() {
    this.db.close();
  }
}
export class FileBlobs {
  constructor(root) {
    this.root = root;
  }
  path(key) {
    if (!/^[a-f0-9-]{36}\.(json|bin)$/.test(key))
      throw Error("Invalid blob key");
    return join(this.root, key);
  }
  async put(key, bytes) {
    const path = this.path(key);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = path + "." + crypto.randomUUID() + ".tmp";
    await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  }
  async get(key) {
    return new Uint8Array(await readFile(this.path(key)));
  }
  async delete(key) {
    try {
      await unlink(this.path(key));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
}
