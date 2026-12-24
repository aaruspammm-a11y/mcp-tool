import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  index,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull().default("owner"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  storageQuotaBytes: integer("storage_quota_bytes").notNull().default(1073741824),
  maxExecutionTimeoutMs: integer("max_execution_timeout_ms").notNull().default(300000),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // execute_code | run_command | process_file | render_html | render_video
    environment: text("environment").notNull(), // python | node | bash | media | browser | pdf | svg
    status: text("status").notNull().default("queued"), // queued | running | completed | failed | cancelled
    stage: text("stage").notNull().default("queued"),
    progress: integer("progress").notNull().default(0),
    description: text("description"),
    payloadJson: text("payload_json").notNull(),
    resultJson: text("result_json"),
    errorMessage: text("error_message"),
    exitCode: integer("exit_code"),
    durationMs: integer("duration_ms"),
    workerId: text("worker_id"),
    targetWorkerType: text("target_worker_type").default("any"), // any | cloud | local-mac
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(2),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
  },
  (table) => [
    index("tasks_workspace_idx").on(table.workspaceId),
    index("tasks_status_idx").on(table.status),
    index("tasks_created_idx").on(table.createdAt),
  ]
);

export const taskAttempts = pgTable(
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
    startedAt: timestamp("started_at").defaultNow().notNull(),
    completedAt: timestamp("completed_at"),
  },
  (table) => [index("task_attempts_task_idx").on(table.taskId)]
);

export const taskLogs = pgTable(
  "task_logs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    stream: text("stream").notNull().default("stdout"), // stdout | stderr | system
    message: text("message").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("task_logs_task_idx").on(table.taskId)]
);

export const artifacts = pgTable(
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
    storageBackend: text("storage_backend").notNull().default("local"), // local | s3
    checksumSha256: text("checksum_sha256"),
    previewArtifactId: text("preview_artifact_id"),
    metadataJson: text("metadata_json"),
    verificationStatus: text("verification_status").notNull().default("unverified"), // unverified | passed | failed
    verificationJson: text("verification_json"),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("artifacts_workspace_idx").on(table.workspaceId),
    index("artifacts_task_idx").on(table.taskId),
  ]
);

export const workers = pgTable("workers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  workerType: text("worker_type").notNull().default("cloud"), // cloud | local-mac
  status: text("status").notNull().default("online"), // online | busy | offline | paused
  hostname: text("hostname"),
  platform: text("platform"),
  capabilitiesJson: text("capabilities_json").notNull(),
  allowedFoldersJson: text("allowed_folders_json"),
  allowedAppsJson: text("allowed_apps_json"),
  currentTaskId: text("current_task_id"),
  lastHeartbeatAt: timestamp("last_heartbeat_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const toolRegistry = pgTable("tool_registry", {
  name: text("name").primaryKey(),
  category: text("category").notNull(),
  description: text("description").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  requiresApproval: boolean("requires_approval").notNull().default(false),
  environment: text("environment").notNull(),
  configJson: text("config_json"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    userId: text("user_id").notNull(),
    actor: text("actor").notNull(), // mcp | dashboard | worker | system
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    detailsJson: text("details_json"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("audit_workspace_idx").on(table.workspaceId)]
);
