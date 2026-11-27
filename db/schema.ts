import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
export const uploads = sqliteTable(
  "uploads",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    blobKey: text("blob_key").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    sheets: text("sheets").notNull(),
    bytes: integer("bytes").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("uploads_owner_expiry").on(t.owner, t.expiresAt)],
);
export const datasets = sqliteTable(
  "datasets",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    title: text("title").notNull(),
    head: text("head").notNull(),
    policy: text("policy").notNull(),
    policyRevision: integer("policy_revision").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("datasets_owner").on(t.owner)],
);
export const versions = sqliteTable(
  "versions",
  {
    id: text("id").primaryKey(),
    datasetId: text("dataset_id").notNull(),
    owner: text("owner").notNull(),
    blobKey: text("blob_key").notNull(),
    bytes: integer("bytes").notNull(),
    rowCount: integer("row_count").notNull(),
    columnCount: integer("column_count").notNull(),
    summary: text("summary").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("versions_owner_dataset").on(t.owner, t.datasetId, t.createdAt),
  ],
);
export const proposals = sqliteTable(
  "proposals",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    datasetId: text("dataset_id").notNull(),
    baseVersion: text("base_version").notNull(),
    policyRevision: integer("policy_revision").notNull(),
    resultVersion: text("result_version").notNull(),
    blobKey: text("blob_key").notNull(),
    bytes: integer("bytes").notNull(),
    rowCount: integer("row_count").notNull(),
    columnCount: integer("column_count").notNull(),
    plan: text("plan").notNull(),
    diff: text("diff").notNull(),
    tokenHash: text("token_hash").notNull(),
    status: text("status").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("proposals_owner_expiry").on(t.owner, t.expiresAt)],
);
export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    datasetId: text("dataset_id").notNull(),
    operation: text("operation").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("events_owner_dataset").on(t.owner, t.datasetId, t.createdAt)],
);
export const csrfTokens = sqliteTable(
  "csrf_tokens",
  {
    hash: text("hash").primaryKey(),
    owner: text("owner").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("csrf_expiry").on(t.expiresAt)],
);
export const rateBuckets = sqliteTable(
  "rate_buckets",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("rates_expiry").on(t.expiresAt)],
);
export const quotas = sqliteTable("quotas", {
  owner: text("owner").primaryKey(),
  bytes: integer("bytes").notNull(),
});
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
});
export const sessions = sqliteTable(
  "sessions",
  {
    hash: text("hash").primaryKey(),
    owner: text("owner").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [index("sessions_expiry").on(t.expiresAt)],
);
export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  seenAt: integer("seen_at").notNull(),
  model: text("model").notNull(),
});
export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    datasetId: text("dataset_id").notNull(),
    baseVersion: text("base_version").notNull(),
    policyRevision: integer("policy_revision").notNull(),
    payload: text("payload").notNull(),
    result: text("result"),
    status: text("status").notNull(),
    leaseHash: text("lease_hash"),
    leaseUntil: integer("lease_until"),
    attempts: integer("attempts").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("jobs_claim").on(t.status, t.expiresAt, t.leaseUntil),
    index("jobs_owner").on(t.owner, t.datasetId),
  ],
);
