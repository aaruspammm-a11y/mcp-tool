import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { ensureTursoSchema, getTursoClient, isTursoEnabled } from "@/lib/db/turso";
import { getDbConnection } from "@/lib/db";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";
import { getTaskById } from "@/lib/services/tasks";
import { inferMimeType } from "@/lib/services/mime";
import { sanitizeFilename } from "@/lib/security";
import { createArtifactFromBytes } from "@/lib/services/artifacts";
import fs from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";

const FinalizeSchema = z.object({
  artifactId: z.string().min(1),
  filename: z.string().min(1),
  mimeType: z.string().optional(),
  totalChunks: z.number().int().min(1),
  sizeBytes: z.number().int().min(0),
  metadata: z.record(z.unknown()).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;
  const { id } = await context.params;

  const task = await getTaskById(id);
  if (!task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  const body = await req.json().catch(() => null);
  const parsed = FinalizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { artifactId, totalChunks, sizeBytes, metadata } = parsed.data;
  const safeName = sanitizeFilename(parsed.data.filename);
  const mimeType = inferMimeType(safeName, parsed.data.mimeType);

  if (isTursoEnabled()) {
    await ensureTursoSchema();
    const client = getTursoClient();
    const storageKey = `${task.workspaceId}/${artifactId}/${safeName}`;
    await client.execute({
      sql: "INSERT OR REPLACE INTO artifact_blobs (artifact_id, storage_key, mime_type, size_bytes, total_chunks, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      args: [artifactId, storageKey, mimeType, sizeBytes, totalChunks, Date.now()],
    });
    const now = new Date();
    const { db, schema } = getDbConnection();
    await db.insert(schema.artifacts).values({
      id: artifactId,
      workspaceId: task.workspaceId,
      userId: task.userId,
      taskId: task.id,
      filename: safeName,
      folder: "",
      mimeType,
      sizeBytes,
      storageKey,
      storageBackend: "turso",
      checksumSha256: null,
      previewArtifactId: null,
      metadataJson: metadata ? JSON.stringify(metadata) : null,
      verificationStatus: "unverified",
      createdAt: now,
    });
    return NextResponse.json({
      ok: true,
      artifact: {
        id: artifactId,
        workspaceId: task.workspaceId,
        userId: task.userId,
        taskId: task.id,
        filename: safeName,
        folder: "",
        mimeType,
        sizeBytes,
        storageKey,
        storageBackend: "turso",
        createdAt: now.toISOString(),
      },
    });
  }

  if (isFirestoreEnabled()) {
    const db = getFirestoreDb();
    const storageKey = `${task.workspaceId}/${artifactId}/${safeName}`;
    await db.collection("artifact_blobs").doc(artifactId).set({
      storageKey,
      mimeType,
      sizeBytes,
      totalChunks,
      createdAt: Date.now(),
    });
    const record = {
      id: artifactId,
      workspaceId: task.workspaceId,
      userId: task.userId,
      taskId: task.id,
      filename: safeName,
      folder: "",
      mimeType,
      sizeBytes,
      storageKey,
      storageBackend: "firestore",
      checksumSha256: null,
      previewArtifactId: null,
      metadata: metadata ?? null,
      verificationStatus: "unverified",
      verification: null,
      deletedAt: null,
      createdAt: new Date().toISOString(),
    };
    await db.collection("artifacts").doc(artifactId).set(record);
    return NextResponse.json({ ok: true, artifact: record });
  }

  // Local fallback: stitch chunks
  const dir = path.resolve(process.cwd(), ".data/tmp_chunks", artifactId);
  const buffers: Buffer[] = [];
  for (let i = 0; i < totalChunks; i++) {
    buffers.push(await fs.readFile(path.join(dir, `${i}.bin`)));
  }
  await fs.rm(dir, { recursive: true, force: true });
  const artifact = await createArtifactFromBytes({
    workspaceId: task.workspaceId,
    userId: task.userId,
    taskId: task.id,
    filename: safeName,
    mimeType,
    data: Buffer.concat(buffers),
    metadata,
    actor: "worker",
  });
  return NextResponse.json({ ok: true, artifact });
}
