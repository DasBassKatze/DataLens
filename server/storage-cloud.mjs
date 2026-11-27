export class D1Store {
  constructor(db) {
    this.db = db;
  }
  async one(sql, ...args) {
    return this.db
      .prepare(sql)
      .bind(...args)
      .first();
  }
  async all(sql, ...args) {
    return (
      await this.db
        .prepare(sql)
        .bind(...args)
        .all()
    ).results;
  }
  async run(sql, ...args) {
    const r = await this.db
      .prepare(sql)
      .bind(...args)
      .run();
    return { changes: r.meta.changes };
  }
  async batch(statements) {
    return (
      await this.db.batch(
        statements.map(([s, args = []]) => this.db.prepare(s).bind(...args)),
      )
    ).map((r) => ({ changes: r.meta.changes }));
  }
}
export class R2Blobs {
  constructor(bucket) {
    this.bucket = bucket;
  }
  async put(k, b) {
    await this.bucket.put(k, b);
  }
  async get(k) {
    const v = await this.bucket.get(k);
    if (!v) throw Error("Missing data blob");
    return new Uint8Array(await v.arrayBuffer());
  }
  async delete(k) {
    await this.bucket.delete(k);
  }
}
