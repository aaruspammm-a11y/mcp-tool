import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { getDbConnection } from "@/lib/db";
import { ensureSeeded } from "@/lib/db/seed";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";
import { recordAuditEvent } from "./audit";

export type TaskType =
  | "execute_code"
  | "run_command"
  | "process_file"
  | "render_html"
  | "render_video"
  | "edit_video"
  | "composite_image";

export type TaskEnvironment =
  | "python"
  | "node"
  | "bash"
  | "media"
  | "browser"
  | "pdf"
  | "svg";

export type TaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface TaskRecord {
  id: string;
  workspaceId: string;
  userId: string;
  type: TaskType;
  environment: TaskEnvironment;
  status: TaskStatus;
  stage: string;
  progress: number;
  description: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  exitCode: number | null;
  durationMs: number | null;
  workerId: string | null;
  targetWorkerType: string | null;
  attemptCount: number;
  maxAttempts: number;
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

function mapTaskRow(row: {
  id: string;
  workspaceId: string;
  userId: string;
  type: string;
  environment: string;
  status: string;
  stage: string;
  progress: number;
  description: string | null;
  payloadJson: string;
  resultJson: string | null;
  errorMessage: string | null;
  exitCode: number | null;
  durationMs: number | null;
  workerId: string | null;
  targetWorkerType: string | null;
  attemptCount: number;
  maxAttempts: number;
  cancelRequested: boolean;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}): TaskRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    type: row.type as TaskType,
    environment: row.environment as TaskEnvironment,
    status: row.status as TaskStatus,
    stage: row.stage,
    progress: row.progress,
    description: row.description,
    payload: JSON.parse(row.payloadJson),
    result: row.resultJson ? JSON.parse(row.resultJson) : null,
    errorMessage: row.errorMessage,
    exitCode: row.exitCode,
    durationMs: row.durationMs,
    workerId: row.workerId,
    targetWorkerType: row.targetWorkerType,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    cancelRequested: Boolean(row.cancelRequested),
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export async function createTask(params: {
  workspaceId: string;
  userId: string;
  type: TaskType;
  environment: TaskEnvironment;
  description?: string;
  payload: Record<string, unknown>;
  targetWorkerType?: "any" | "cloud" | "local-mac";
  maxAttempts?: number;
  actor?: "mcp" | "dashboard" | "system";
}): Promise<TaskRecord> {
  await ensureSeeded();
  const taskId = `task_${crypto.randomUUID()}`;
  const now = new Date();

  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const record: TaskRecord = {
      id: taskId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      type: params.type,
      environment: params.environment,
      status: "queued",
      stage: "queued",
      progress: 0,
      description: params.description ?? null,
      payload: params.payload,
      result: null,
      errorMessage: null,
      exitCode: null,
      durationMs: null,
      workerId: null,
      targetWorkerType: params.targetWorkerType ?? "any",
      attemptCount: 0,
      maxAttempts: params.maxAttempts ?? 2,
      cancelRequested: false,
      createdAt: now.toISOString(),
      startedAt: null,
      completedAt: null,
    };
    await fsDb.collection("tasks").doc(taskId).set(record);
    await appendTaskLog(taskId, "system", `Task ${taskId} queued (${params.type}/${params.environment})`);
    await recordAuditEvent({
      workspaceId: params.workspaceId,
      userId: params.userId,
      actor: params.actor ?? "system",
      action: "task.created",
      resourceType: "task",
      resourceId: taskId,
      details: { type: params.type, environment: params.environment },
    });
    return record;
  }

  const { db, schema } = getDbConnection();

  await db.insert(schema.tasks).values({
    id: taskId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    type: params.type,
    environment: params.environment,
    status: "queued",
    stage: "queued",
    progress: 0,
    description: params.description ?? null,
    payloadJson: JSON.stringify(params.payload),
    targetWorkerType: params.targetWorkerType ?? "any",
    attemptCount: 0,
    maxAttempts: params.maxAttempts ?? 2,
    cancelRequested: false,
    createdAt: now,
  });

  await appendTaskLog(taskId, "system", `Task ${taskId} queued (${params.type}/${params.environment})`);

  await recordAuditEvent({
    workspaceId: params.workspaceId,
    userId: params.userId,
    actor: params.actor ?? "system",
    action: "task.created",
    resourceType: "task",
    resourceId: taskId,
    details: { type: params.type, environment: params.environment },
  });

  const created = await getTaskById(taskId, params.workspaceId);
  if (!created) throw new Error("Failed to load created task");
  return created;
}

export async function getTaskById(
  taskId: string,
  workspaceId?: string
): Promise<TaskRecord | null> {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb.collection("tasks").doc(taskId).get();
    if (!snap.exists) return null;
    const data = snap.data() as TaskRecord;
    if (workspaceId && data.workspaceId !== workspaceId) return null;
    return data;
  }
  const { db, schema } = getDbConnection();
  const conditions = [eq(schema.tasks.id, taskId)];
  if (workspaceId) {
    conditions.push(eq(schema.tasks.workspaceId, workspaceId));
  }
  const rows = await db
    .select()
    .from(schema.tasks)
    .where(and(...conditions))
    .limit(1);

  if (rows.length === 0) return null;
  return mapTaskRow(rows[0]);
}

export async function listTasks(params: {
  workspaceId: string;
  status?: TaskStatus;
  limit?: number;
}): Promise<TaskRecord[]> {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb
      .collection("tasks")
      .where("workspaceId", "==", params.workspaceId)
      .get();
    let docs = snap.docs.map((d) => d.data() as TaskRecord);
    if (params.status) {
      docs = docs.filter((d) => d.status === params.status);
    }
    docs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return docs.slice(0, params.limit ?? 50);
  }
  const { db, schema } = getDbConnection();
  const conditions = [eq(schema.tasks.workspaceId, params.workspaceId)];
  if (params.status) {
    conditions.push(eq(schema.tasks.status, params.status));
  }

  const rows = await db
    .select()
    .from(schema.tasks)
    .where(and(...conditions))
    .orderBy(desc(schema.tasks.createdAt))
    .limit(params.limit ?? 50);

  return rows.map(mapTaskRow);
}

export async function appendTaskLog(
  taskId: string,
  stream: "stdout" | "stderr" | "system",
  message: string
): Promise<void> {
  if (!message) return;
  const id = `log_${crypto.randomUUID()}`;
  const now = new Date();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("task_logs").doc(id).set({
      id,
      taskId,
      stream,
      message: message.slice(0, 32768),
      createdAt: now.toISOString(),
    });
    return;
  }
  const { db, schema } = getDbConnection();
  await db.insert(schema.taskLogs).values({
    id,
    taskId,
    stream,
    message: message.slice(0, 32768),
    createdAt: now,
  });
}

export async function getTaskLogs(
  taskId: string,
  options?: { stream?: "stdout" | "stderr" | "system"; offset?: number; limit?: number }
): Promise<{
  logs: Array<{ id: string; stream: string; message: string; createdAt: string }>;
  total: number;
  hasMore: boolean;
}> {
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb
      .collection("task_logs")
      .where("taskId", "==", taskId)
      .get();
    let docs = snap.docs.map(
      (d) =>
        d.data() as {
          id: string;
          stream: string;
          message: string;
          createdAt: string;
        }
    );
    if (options?.stream) {
      docs = docs.filter((d) => d.stream === options.stream);
    }
    docs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const offset = options?.offset ?? 0;
    const limit = options?.limit ?? 200;
    const sliced = docs.slice(offset, offset + limit);
    return {
      logs: sliced,
      total: docs.length,
      hasMore: offset + limit < docs.length,
    };
  }
  const { db, schema } = getDbConnection();
  const conditions = [eq(schema.taskLogs.taskId, taskId)];
  if (options?.stream) {
    conditions.push(eq(schema.taskLogs.stream, options.stream));
  }

  const allRows = await db
    .select()
    .from(schema.taskLogs)
    .where(and(...conditions))
    .orderBy(asc(schema.taskLogs.createdAt));

  const offset = options?.offset ?? 0;
  const limit = options?.limit ?? 200;
  const sliced = allRows.slice(offset, offset + limit);

  return {
    logs: sliced.map((r) => ({
      id: r.id,
      stream: r.stream,
      message: r.message,
      createdAt: r.createdAt.toISOString(),
    })),
    total: allRows.length,
    hasMore: offset + limit < allRows.length,
  };
}

export async function cancelTask(
  taskId: string,
  workspaceId: string,
  userId: string,
  actor: "mcp" | "dashboard" | "system" = "dashboard"
): Promise<{ cancelled: boolean; task: TaskRecord | null; reason: string }> {
  const task = await getTaskById(taskId, workspaceId);
  if (!task) {
    return { cancelled: false, task: null, reason: "Task not found" };
  }
  if (
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "cancelled"
  ) {
    return {
      cancelled: false,
      task,
      reason: `Task already in terminal state: ${task.status}`,
    };
  }

  const now = new Date();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("tasks").doc(taskId).update(
      task.status === "queued"
        ? {
            status: "cancelled",
            stage: "cancelled",
            cancelRequested: true,
            completedAt: now.toISOString(),
          }
        : {
            cancelRequested: true,
            stage: "cancelling",
          }
    );
  } else {
    const { db, schema } = getDbConnection();
    if (task.status === "queued") {
      await db
        .update(schema.tasks)
        .set({
          status: "cancelled",
          stage: "cancelled",
          cancelRequested: true,
          completedAt: now,
        })
        .where(eq(schema.tasks.id, taskId));
    } else {
      await db
        .update(schema.tasks)
        .set({
          cancelRequested: true,
          stage: "cancelling",
        })
        .where(eq(schema.tasks.id, taskId));
    }
  }

  await appendTaskLog(taskId, "system", `Cancellation requested by ${actor}`);
  await recordAuditEvent({
    workspaceId,
    userId,
    actor,
    action: "task.cancelled",
    resourceType: "task",
    resourceId: taskId,
  });

  const updated = await getTaskById(taskId, workspaceId);
  return {
    cancelled: true,
    task: updated,
    reason:
      task.status === "queued"
        ? "Queued task cancelled immediately"
        : "Cancellation signal sent to running worker",
  };
}

export async function claimNextTask(
  workerId: string,
  workerType: "cloud" | "local-mac"
): Promise<TaskRecord | null> {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb
      .collection("tasks")
      .where("status", "==", "queued")
      .get();
    const candidates = snap.docs
      .map((d) => d.data() as TaskRecord)
      .filter(
        (t) => t.targetWorkerType === "any" || t.targetWorkerType === workerType
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (candidates.length === 0) return null;
    const candidate = candidates[0];
    const nowIso = new Date().toISOString();
    const claimed = await fsDb.runTransaction(async (tx) => {
      const ref = fsDb.collection("tasks").doc(candidate.id);
      const latest = await tx.get(ref);
      const data = latest.data() as TaskRecord | undefined;
      if (!data || data.status !== "queued") return null;
      const updated: TaskRecord = {
        ...data,
        status: "running",
        stage: "starting",
        progress: 5,
        workerId,
        attemptCount: data.attemptCount + 1,
        startedAt: nowIso,
      };
      tx.update(ref, {
        status: "running",
        stage: "starting",
        progress: 5,
        workerId,
        attemptCount: updated.attemptCount,
        startedAt: nowIso,
      });
      return updated;
    });
    if (!claimed) return null;
    await appendTaskLog(
      candidate.id,
      "system",
      `Claimed by worker ${workerId} (${workerType}), attempt ${claimed.attemptCount}`
    );
    return claimed;
  }
  const { db, schema } = getDbConnection();

  const queued = await db
    .select()
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.status, "queued"),
        or(
          eq(schema.tasks.targetWorkerType, "any"),
          eq(schema.tasks.targetWorkerType, workerType)
        )
      )
    )
    .orderBy(asc(schema.tasks.createdAt))
    .limit(1);

  if (queued.length === 0) return null;
  const candidate = queued[0];
  const now = new Date();

  const updatedRows = await db
    .update(schema.tasks)
    .set({
      status: "running",
      stage: "starting",
      progress: 5,
      workerId,
      attemptCount: candidate.attemptCount + 1,
      startedAt: now,
    })
    .where(
      and(eq(schema.tasks.id, candidate.id), eq(schema.tasks.status, "queued"))
    )
    .returning();

  if (updatedRows.length === 0) return null;

  await db.insert(schema.taskAttempts).values({
    id: `att_${crypto.randomUUID()}`,
    taskId: candidate.id,
    attemptNumber: candidate.attemptCount + 1,
    workerId,
    status: "running",
    startedAt: now,
  });

  await appendTaskLog(
    candidate.id,
    "system",
    `Claimed by worker ${workerId} (${workerType}), attempt ${candidate.attemptCount + 1}`
  );

  return mapTaskRow(updatedRows[0]);
}

export async function updateTaskProgress(
  taskId: string,
  stage: string,
  progress: number
): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(progress)));
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("tasks").doc(taskId).update({
      stage,
      progress: clamped,
    });
    return;
  }
  const { db, schema } = getDbConnection();
  await db
    .update(schema.tasks)
    .set({
      stage,
      progress: clamped,
    })
    .where(eq(schema.tasks.id, taskId));
}

export async function completeTask(
  taskId: string,
  params: {
    status: "completed" | "failed" | "cancelled";
    exitCode?: number | null;
    durationMs?: number | null;
    result?: Record<string, unknown> | null;
    errorMessage?: string | null;
  }
): Promise<void> {
  const now = new Date();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("tasks").doc(taskId).update({
      status: params.status,
      stage: params.status,
      ...(params.status === "completed" ? { progress: 100 } : {}),
      exitCode: params.exitCode ?? null,
      durationMs: params.durationMs ?? null,
      result: params.result ?? null,
      errorMessage: params.errorMessage ?? null,
      completedAt: now.toISOString(),
    });
    return;
  }
  const { db, schema } = getDbConnection();

  await db
    .update(schema.tasks)
    .set({
      status: params.status,
      stage: params.status,
      progress: params.status === "completed" ? 100 : undefined,
      exitCode: params.exitCode ?? null,
      durationMs: params.durationMs ?? null,
      resultJson: params.result ? JSON.stringify(params.result) : null,
      errorMessage: params.errorMessage ?? null,
      completedAt: now,
    })
    .where(eq(schema.tasks.id, taskId));

  const latestAttempt = await db
    .select()
    .from(schema.taskAttempts)
    .where(
      and(
        eq(schema.taskAttempts.taskId, taskId),
        inArray(schema.taskAttempts.status, ["running"])
      )
    )
    .orderBy(desc(schema.taskAttempts.startedAt))
    .limit(1);

  if (latestAttempt.length > 0) {
    await db
      .update(schema.taskAttempts)
      .set({
        status: params.status,
        exitCode: params.exitCode ?? null,
        durationMs: params.durationMs ?? null,
        errorMessage: params.errorMessage ?? null,
        completedAt: now,
      })
      .where(eq(schema.taskAttempts.id, latestAttempt[0].id));
  }
}

export async function waitForTaskCompletion(
  taskId: string,
  workspaceId: string,
  maxWaitMs = 8000
): Promise<TaskRecord> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const task = await getTaskById(taskId, workspaceId);
    if (!task) throw new Error(`Task ${taskId} not found`);
    if (
      task.status === "completed" ||
      task.status === "failed" ||
      task.status === "cancelled"
    ) {
      return task;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const latest = await getTaskById(taskId, workspaceId);
  if (!latest) throw new Error(`Task ${taskId} not found`);
  return latest;
}
