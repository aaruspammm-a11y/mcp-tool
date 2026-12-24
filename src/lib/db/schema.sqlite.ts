import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull().default("owner"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
});

export const workspaces = sqliteTable("workspaces", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  storageQuotaBytes: integer("storage_quota_bytes").notNull().default(1073741824),
  maxExecutionTimeoutMs: integer("max_execution_timeout_ms").notNull().default(300000),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
});

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    environment: text("environment").notNull(),
    status: text("status").notNull().default("queued"),
    stage: text("stage").notNull().default("queued"),
    progress: integer("progress").notNull().default(0),
    description: text("description"),
    payloadJson: text("payload_json").notNull(),
    resultJson: text("result_json"),
    errorMessage: text("error_message"),
    exitCode: integer("exit_code"),
    durationMs: integer("duration_ms"),
    workerId: text("worker_id"),
    targetWorkerType: text("target_worker_type").default("any"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(2),
    cancelRequested: integer("cancel_requested", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("tasks_workspace_idx").on(table.workspaceId),
    index("tasks_status_idx").on(table.status),
    index("tasks_created_idx").on(table.createdAt),
  ]
);

export const taskAttempts = sqliteTable(
  "task_attempts",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    attemptNumber: integer("attempt_number").notNull(),
    workerId: text("worker_id"),
    status: text("status").notNull(),
    exitCode: integer("exit_code"),
    durationMs: integer("duration_ms"),
    errorMessage: text("error_message"),
    startedAt: integer("started_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("task_attempts_task_idx").on(table.taskId)]
);

export const taskLogs = sqliteTable(
  "task_logs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    stream: text("stream").notNull().default("stdout"),
    message: text("message").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => [index("task_logs_task_idx").on(table.taskId)]
);

export const artifacts = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: text("task_id"),
    filename: text("filename").notNull(),
    folder: text("folder").notNull().default(""),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    storageBackend: text("storage_backend").notNull().default("local"),
    checksumSha256: text("checksum_sha256"),
    previewArtifactId: text("preview_artifact_id"),
    metadataJson: text("metadata_json"),
    verificationStatus: text("verification_status").notNull().default("unverified"),
    verificationJson: text("verification_json"),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => [
    index("artifacts_workspace_idx").on(table.workspaceId),
    index("artifacts_task_idx").on(table.taskId),
  ]
);

export const workers = sqliteTable("workers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  workerType: text("worker_type").notNull().default("cloud"),
  status: text("status").notNull().default("online"),
  hostname: text("hostname"),
  platform: text("platform"),
  capabilitiesJson: text("capabilities_json").notNull(),
  allowedFoldersJson: text("allowed_folders_json"),
  allowedAppsJson: text("allowed_apps_json"),
  currentTaskId: text("current_task_id"),
  lastHeartbeatAt: integer("last_heartbeat_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
});

export const toolRegistry = sqliteTable("tool_registry", {
  name: text("name").primaryKey(),
  category: text("category").notNull(),
  description: text("description").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  requiresApproval: integer("requires_approval", { mode: "boolean" })
    .notNull()
    .default(false),
  environment: text("environment").notNull(),
  configJson: text("config_json"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .$defaultFn(() => new Date())
    .notNull(),
});

export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    userId: text("user_id").notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    detailsJson: text("details_json"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => [index("audit_workspace_idx").on(table.workspaceId)]
);
