import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql";
import { Pool } from "pg";
import * as sqliteSchema from "./schema.sqlite";
import * as pgSchema from "./schema.pg";
import { getTursoClient, isTursoEnabled } from "./turso";

const globalForDb = globalThis as unknown as {
  __workspaceDb?: ReturnType<typeof createDbConnection>;
};

export function isPostgresUrl(url?: string): boolean {
  if (!url) return false;
  return url.startsWith("postgres://") || url.startsWith("postgresql://");
}

function initSqliteTables(sqlite: Database.Database) {
  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      storage_quota_bytes INTEGER NOT NULL DEFAULT 1073741824,
      max_execution_timeout_ms INTEGER NOT NULL DEFAULT 300000,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      environment TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      stage TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      description TEXT,
      payload_json TEXT NOT NULL,
      result_json TEXT,
      error_message TEXT,
      exit_code INTEGER,
      duration_ms INTEGER,
      worker_id TEXT,
      target_worker_type TEXT DEFAULT 'any',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 2,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS tasks_workspace_idx ON tasks(workspace_id);
    CREATE INDEX IF NOT EXISTS tasks_status_idx ON tasks(status);
    CREATE INDEX IF NOT EXISTS tasks_created_idx ON tasks(created_at);

    CREATE TABLE IF NOT EXISTS task_attempts (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      attempt_number INTEGER NOT NULL,
      worker_id TEXT,
      status TEXT NOT NULL,
      exit_code INTEGER,
      duration_ms INTEGER,
      error_message TEXT,
      started_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS task_attempts_task_idx ON task_attempts(task_id);

    CREATE TABLE IF NOT EXISTS task_logs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      stream TEXT NOT NULL DEFAULT 'stdout',
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS task_logs_task_idx ON task_logs(task_id);

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_id TEXT,
      filename TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      storage_key TEXT NOT NULL,
      storage_backend TEXT NOT NULL DEFAULT 'local',
      checksum_sha256 TEXT,
      preview_artifact_id TEXT,
      metadata_json TEXT,
      verification_status TEXT NOT NULL DEFAULT 'unverified',
      verification_json TEXT,
      deleted_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifacts_workspace_idx ON artifacts(workspace_id);
    CREATE INDEX IF NOT EXISTS artifacts_task_idx ON artifacts(task_id);

    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      worker_type TEXT NOT NULL DEFAULT 'cloud',
      status TEXT NOT NULL DEFAULT 'online',
      hostname TEXT,
      platform TEXT,
      capabilities_json TEXT NOT NULL,
      allowed_folders_json TEXT,
      allowed_apps_json TEXT,
      current_task_id TEXT,
      last_heartbeat_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tool_registry (
      name TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      requires_approval INTEGER NOT NULL DEFAULT 0,
      environment TEXT NOT NULL,
      config_json TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      details_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS audit_workspace_idx ON audit_events(workspace_id);
  `);
}

function createDbConnection() {
  const dbUrl = process.env.DATABASE_URL;

  if (isTursoEnabled()) {
    const client = getTursoClient();
    const db = drizzleLibsql(client, { schema: sqliteSchema });
    return {
      dialect: "turso" as const,
      db: db as unknown as ReturnType<typeof drizzleSqlite<typeof sqliteSchema>>,
      schema: sqliteSchema,
      turso: client,
    };
  }

  if (isPostgresUrl(dbUrl)) {
    const pool = new Pool({ connectionString: dbUrl });
    const db = drizzlePg(pool, { schema: pgSchema });
    return {
      dialect: "postgres" as const,
      db: db as unknown as ReturnType<typeof drizzleSqlite<typeof sqliteSchema>>,
      schema: pgSchema as unknown as typeof sqliteSchema,
      pool,
    };
  }

  const rawPath = dbUrl?.startsWith("file:")
    ? dbUrl.slice("file:".length)
    : ".data/workspace.db";
  const resolvedPath = path.isAbsolute(rawPath)
    ? rawPath
    : path.resolve(process.cwd(), rawPath);

  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const sqlite = new Database(resolvedPath);
  initSqliteTables(sqlite);

  const db = drizzleSqlite(sqlite, { schema: sqliteSchema });
  return {
    dialect: "sqlite" as const,
    db,
    schema: sqliteSchema,
    sqlite,
  };
}

export function getDbConnection() {
  if (!globalForDb.__workspaceDb) {
    globalForDb.__workspaceDb = createDbConnection();
  }
  return globalForDb.__workspaceDb;
}
