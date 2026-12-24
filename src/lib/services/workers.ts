import { desc, eq } from "drizzle-orm";
import { getDbConnection } from "@/lib/db";
import { ensureSeeded } from "@/lib/db/seed";
import { isTursoEnabled } from "@/lib/db/turso";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";
import { listTasks } from "./tasks";

export interface WorkerCapabilities {
  python: { available: boolean; version?: string };
  node: { available: boolean; version?: string };
  bash: { available: boolean };
  ffmpeg: { available: boolean; version?: string };
  sharp: { available: boolean };
  pdf: { available: boolean };
  svg: { available: boolean; rasterization: boolean; optimization: boolean };
  browser: { available: boolean; engine?: string };
  audio: { available: boolean };
  video: { available: boolean };
  archive: { available: boolean };
  supportedFormats: string[];
  installedLibraries: string[];
}

export interface WorkerRecord {
  id: string;
  name: string;
  workerType: "cloud" | "local-mac";
  status: "online" | "busy" | "offline" | "paused";
  hostname: string | null;
  platform: string | null;
  capabilities: WorkerCapabilities;
  allowedFolders: string[];
  allowedApps: string[];
  currentTaskId: string | null;
  lastHeartbeatAt: string;
  createdAt: string;
}

const WORKER_STALE_MS = 90_000;

function mapWorkerRow(row: {
  id: string;
  name: string;
  workerType: string;
  status: string;
  hostname: string | null;
  platform: string | null;
  capabilitiesJson: string;
  allowedFoldersJson: string | null;
  allowedAppsJson: string | null;
  currentTaskId: string | null;
  lastHeartbeatAt: Date;
  createdAt: Date;
}): WorkerRecord {
  const isStale =
    Date.now() - row.lastHeartbeatAt.getTime() > WORKER_STALE_MS &&
    row.status !== "paused";

  return {
    id: row.id,
    name: row.name,
    workerType: row.workerType as "cloud" | "local-mac",
    status: isStale
      ? "offline"
      : (row.status as "online" | "busy" | "offline" | "paused"),
    hostname: row.hostname,
    platform: row.platform,
    capabilities: JSON.parse(row.capabilitiesJson),
    allowedFolders: row.allowedFoldersJson
      ? JSON.parse(row.allowedFoldersJson)
      : [],
    allowedApps: row.allowedAppsJson ? JSON.parse(row.allowedAppsJson) : [],
    currentTaskId: row.currentTaskId,
    lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function registerWorker(params: {
  id: string;
  name: string;
  workerType: "cloud" | "local-mac";
  hostname?: string;
  platform?: string;
  capabilities: WorkerCapabilities;
  allowedFolders?: string[];
  allowedApps?: string[];
}): Promise<WorkerRecord> {
  await ensureSeeded();
  const now = new Date();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const record: WorkerRecord = {
      id: params.id,
      name: params.name,
      workerType: params.workerType,
      status: "online",
      hostname: params.hostname ?? null,
      platform: params.platform ?? null,
      capabilities: params.capabilities,
      allowedFolders: params.allowedFolders ?? [],
      allowedApps: params.allowedApps ?? [],
      currentTaskId: null,
      lastHeartbeatAt: now.toISOString(),
      createdAt: now.toISOString(),
    };
    await fsDb.collection("workers").doc(params.id).set(record, { merge: true });
    return record;
  }
  const { db, schema } = getDbConnection();

  const existing = await db
    .select()
    .from(schema.workers)
    .where(eq(schema.workers.id, params.id))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(schema.workers)
      .set({
        name: params.name,
        workerType: params.workerType,
        status: "online",
        hostname: params.hostname ?? null,
        platform: params.platform ?? null,
        capabilitiesJson: JSON.stringify(params.capabilities),
        allowedFoldersJson: params.allowedFolders
          ? JSON.stringify(params.allowedFolders)
          : null,
        allowedAppsJson: params.allowedApps
          ? JSON.stringify(params.allowedApps)
          : null,
        currentTaskId: null,
        lastHeartbeatAt: now,
      })
      .where(eq(schema.workers.id, params.id));
  } else {
    await db.insert(schema.workers).values({
      id: params.id,
      name: params.name,
      workerType: params.workerType,
      status: "online",
      hostname: params.hostname ?? null,
      platform: params.platform ?? null,
      capabilitiesJson: JSON.stringify(params.capabilities),
      allowedFoldersJson: params.allowedFolders
        ? JSON.stringify(params.allowedFolders)
        : null,
      allowedAppsJson: params.allowedApps
        ? JSON.stringify(params.allowedApps)
        : null,
      currentTaskId: null,
      lastHeartbeatAt: now,
      createdAt: now,
    });
  }

  const rows = await db
    .select()
    .from(schema.workers)
    .where(eq(schema.workers.id, params.id))
    .limit(1);

  return mapWorkerRow(rows[0]);
}

export async function heartbeatWorker(params: {
  id: string;
  status?: "online" | "busy" | "paused";
  currentTaskId?: string | null;
}): Promise<void> {
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("workers").doc(params.id).set(
      {
        status: params.status ?? "online",
        currentTaskId: params.currentTaskId ?? null,
        lastHeartbeatAt: new Date().toISOString(),
      },
      { merge: true }
    );
    return;
  }
  const { db, schema } = getDbConnection();
  await db
    .update(schema.workers)
    .set({
      status: params.status ?? "online",
      currentTaskId: params.currentTaskId ?? null,
      lastHeartbeatAt: new Date(),
    })
    .where(eq(schema.workers.id, params.id));
}

export async function listWorkers(): Promise<WorkerRecord[]> {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb.collection("workers").get();
    return snap.docs
      .map((d) => {
        const w = d.data() as WorkerRecord;
        const lastMs = new Date(w.lastHeartbeatAt).getTime();
        const isStale = Date.now() - lastMs > WORKER_STALE_MS && w.status !== "paused";
        return { ...w, status: isStale ? ("offline" as const) : w.status };
      })
      .sort((a, b) => b.lastHeartbeatAt.localeCompare(a.lastHeartbeatAt));
  }
  const { db, schema } = getDbConnection();
  const rows = await db
    .select()
    .from(schema.workers)
    .orderBy(desc(schema.workers.lastHeartbeatAt));
  return rows.map(mapWorkerRow);
}

export async function listTools() {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb.collection("tool_registry").get();
    return snap.docs.map((d) => d.data() as {
      name: string;
      category: string;
      description: string;
      enabled: boolean;
      requiresApproval: boolean;
      environment: string;
    });
  }
  const { db, schema } = getDbConnection();
  return db.select().from(schema.toolRegistry);
}

export async function setToolEnabled(name: string, enabled: boolean) {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("tool_registry").doc(name).update({
      enabled,
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  const { db, schema } = getDbConnection();
  await db
    .update(schema.toolRegistry)
    .set({ enabled, updatedAt: new Date() })
    .where(eq(schema.toolRegistry.name, name));
}

export async function getWorkspaceCapabilities() {
  const allWorkers = await listWorkers();
  const activeWorkers = allWorkers.filter(
    (w) => w.status === "online" || w.status === "busy"
  );

  const anyCap = (fn: (c: WorkerCapabilities) => boolean) =>
    activeWorkers.some((w) => fn(w.capabilities));

  const formats = new Set<string>();
  const libraries = new Set<string>();
  for (const w of activeWorkers) {
    w.capabilities.supportedFormats?.forEach((f) => formats.add(f));
    w.capabilities.installedLibraries?.forEach((l) => libraries.add(l));
  }

  return {
    activeWorkerCount: activeWorkers.length,
    localMacAvailable: activeWorkers.some((w) => w.workerType === "local-mac"),
    cloudWorkerAvailable: activeWorkers.some((w) => w.workerType === "cloud"),
    python: {
      available: anyCap((c) => c.python?.available),
      version: activeWorkers.find((w) => w.capabilities.python?.version)
        ?.capabilities.python.version,
    },
    node: {
      available: anyCap((c) => c.node?.available),
      version: activeWorkers.find((w) => w.capabilities.node?.version)
        ?.capabilities.node.version,
    },
    bash: { available: anyCap((c) => c.bash?.available) },
    ffmpeg: {
      available: anyCap((c) => c.ffmpeg?.available),
      version: activeWorkers.find((w) => w.capabilities.ffmpeg?.version)
        ?.capabilities.ffmpeg.version,
    },
    pdf: { available: true },
    imageProcessing: { available: true },
    svg: {
      available: true,
      rasterization: true,
      optimization: true,
    },
    htmlRendering: { available: true },
    browserRendering: {
      available: anyCap((c) => c.browser?.available),
      engine: activeWorkers.find((w) => w.capabilities.browser?.engine)
        ?.capabilities.browser.engine,
    },
    audio: { available: anyCap((c) => c.audio?.available) },
    video: { available: anyCap((c) => c.video?.available) },
    archive: { available: true },
    supportedFormats: Array.from(formats),
    installedLibraries: Array.from(libraries),
    limits: {
      defaultTimeoutMs: Number(process.env.DEFAULT_EXECUTION_TIMEOUT_MS || 30000),
      maxTimeoutMs: Number(process.env.MAX_EXECUTION_TIMEOUT_MS || 300000),
      maxArtifactSizeBytes: Number(
        process.env.MAX_ARTIFACT_SIZE_BYTES || 104857600
      ),
    },
  };
}

export async function getWorkspaceStatus(workspaceId: string) {
  const [workersList, recentTasks, tools, capabilities] = await Promise.all([
    listWorkers(),
    listTasks({ workspaceId, limit: 100 }),
    listTools(),
    getWorkspaceCapabilities(),
  ]);

  const onlineWorkers = workersList.filter(
    (w) => w.status === "online" || w.status === "busy"
  );
  const queuedCount = recentTasks.filter((t) => t.status === "queued").length;
  const runningCount = recentTasks.filter((t) => t.status === "running").length;

  return {
    health: onlineWorkers.length > 0 ? "healthy" : "degraded_no_workers",
    serviceVersion: "1.0.0",
    storageBackend: process.env.S3_BUCKET
      ? "s3"
      : isTursoEnabled()
      ? "turso"
      : isFirestoreEnabled()
      ? "firestore"
      : "local",
    storageAvailable: true,
    workers: {
      total: workersList.length,
      online: onlineWorkers.length,
      cloudOnline: onlineWorkers.filter((w) => w.workerType === "cloud").length,
      localMacOnline: onlineWorkers.filter((w) => w.workerType === "local-mac")
        .length,
    },
    queue: {
      queued: queuedCount,
      running: runningCount,
    },
    enabledToolCategories: Array.from(
      new Set(tools.filter((t) => t.enabled).map((t) => t.category))
    ),
    availableRuntimes: [
      capabilities.python.available ? "python" : null,
      capabilities.node.available ? "node" : null,
      capabilities.bash.available ? "bash" : null,
      capabilities.ffmpeg.available ? "ffmpeg" : null,
      capabilities.browserRendering.available ? "browser" : null,
    ].filter(Boolean),
    limits: capabilities.limits,
  };
}
