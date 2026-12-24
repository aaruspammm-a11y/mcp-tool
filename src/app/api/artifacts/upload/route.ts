import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/api/auth";
import { getDbConnection } from "@/lib/db";
import { ensureTursoSchema, getTursoClient, isTursoEnabled } from "@/lib/db/turso";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";
import { sanitizeFilename, verifyArtifactToken } from "@/lib/security";
import { createArtifactFromBytes } from "@/lib/services/artifacts";
import { inferMimeType } from "@/lib/services/mime";

export const dynamic = "force-dynamic";

const ChunkBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("chunk"),
    artifactId: z.string().min(1),
    chunkIndex: z.number().int().min(0),
    dataBase64: z.string().min(1),
  }),
  z.object({
    action: z.literal("finalize"),
    artifactId: z.string().min(1),
    filename: z.string().min(1),
    mimeType: z.string().optional(),
    totalChunks: z.number().int().min(1),
    sizeBytes: z.number().int().min(0),
  }),
]);

async function handleSignedUpload(req: Request) {
  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const auth = requireApiAuth(req);
    if (auth instanceof NextResponse) return auth;
    const body = await req.json().catch(() => null);
    const parsed = ChunkBodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    }

    if (parsed.data.action === "chunk") {
      const { artifactId, chunkIndex, dataBase64 } = parsed.data;
      if (isTursoEnabled()) {
        await ensureTursoSchema();
        const client = getTursoClient();
        await client.execute({
          sql: "INSERT OR REPLACE INTO artifact_chunks (artifact_id, chunk_index, data_base64) VALUES (?, ?, ?)",
          args: [artifactId, chunkIndex, dataBase64],
        });
      } else if (isFirestoreEnabled()) {
        const db = getFirestoreDb();
        await db
          .collection("artifact_blobs")
          .doc(artifactId)
          .collection("chunks")
          .doc(String(chunkIndex))
          .set({ index: chunkIndex, dataBase64 });
      } else {
        const dir = path.resolve(process.cwd(), ".data/tmp_chunks", artifactId);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(
          path.join(dir, `${chunkIndex}.bin`),
          Buffer.from(dataBase64, "base64")
        );
      }
      return NextResponse.json({ ok: true, artifactId, chunkIndex });
    }

    const { artifactId, totalChunks, sizeBytes } = parsed.data;
    const safeName = sanitizeFilename(parsed.data.filename);
    const mimeType = inferMimeType(safeName, parsed.data.mimeType);
    const storageKey = `${auth.workspaceId}/${artifactId}/${safeName}`;
    const now = new Date();

    if (isTursoEnabled()) {
      await ensureTursoSchema();
      const client = getTursoClient();
      await client.execute({
        sql: "INSERT OR REPLACE INTO artifact_blobs (artifact_id, storage_key, mime_type, size_bytes, total_chunks, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [artifactId, storageKey, mimeType, sizeBytes, totalChunks, Date.now()],
      });
      const { db, schema } = getDbConnection();
      await db.insert(schema.artifacts).values({
        id: artifactId,
        workspaceId: auth.workspaceId,
        userId: auth.userId,
        taskId: null,
        filename: safeName,
        folder: "",
        mimeType,
        sizeBytes,
        storageKey,
        storageBackend: "turso",
        checksumSha256: null,
        previewArtifactId: null,
        metadataJson: null,
        verificationStatus: "unverified",
        createdAt: now,
      });
      return NextResponse.json(
        {
          ok: true,
          artifact: {
            id: artifactId,
            workspaceId: auth.workspaceId,
            userId: auth.userId,
            taskId: null,
            filename: safeName,
            mimeType,
            sizeBytes,
            storageBackend: "turso",
            verificationStatus: "unverified",
            createdAt: now.toISOString(),
          },
        },
        { status: 201 }
      );
    }

    if (isFirestoreEnabled()) {
      const db = getFirestoreDb();
      await db.collection("artifact_blobs").doc(artifactId).set({
        storageKey,
        mimeType,
        sizeBytes,
        totalChunks,
        createdAt: Date.now(),
      });
      const record = {
        id: artifactId,
        workspaceId: auth.workspaceId,
        userId: auth.userId,
        taskId: null,
        filename: safeName,
        folder: "",
        mimeType,
        sizeBytes,
        storageKey,
        storageBackend: "firestore",
        checksumSha256: null,
        previewArtifactId: null,
        metadata: null,
        verificationStatus: "unverified",
        verification: null,
        deletedAt: null,
        createdAt: now.toISOString(),
      };
      await db.collection("artifacts").doc(artifactId).set(record);
      return NextResponse.json({ ok: true, artifact: record }, { status: 201 });
    }

    const dir = path.resolve(process.cwd(), ".data/tmp_chunks", artifactId);
    const buffers: Buffer[] = [];
    for (let i = 0; i < totalChunks; i++) {
      buffers.push(await fs.readFile(path.join(dir, `${i}.bin`)));
    }
    await fs.rm(dir, { recursive: true, force: true });
    const artifact = await createArtifactFromBytes({
      workspaceId: auth.workspaceId,
      userId: auth.userId,
      filename: safeName,
      mimeType,
      data: Buffer.concat(buffers),
      actor: auth.actor,
    });
    return NextResponse.json({ ok: true, artifact }, { status: 201 });
  }

  const { searchParams } = new URL(req.url);
  const uploadId = searchParams.get("uploadId") || "";
  const expires = Number(searchParams.get("expires") || 0);
  const token = searchParams.get("token") || "";

  if (!uploadId || !token || !verifyArtifactToken(uploadId, "upload", expires, token)) {
    return NextResponse.json(
      { error: "Invalid or expired upload signature" },
      { status: 401 }
    );
  }

  const filename =
    searchParams.get("filename") ||
    req.headers.get("x-filename") ||
    `upload_${uploadId}.bin`;
  const folder = searchParams.get("folder") || req.headers.get("x-folder") || "";
  const mimeType = contentType || undefined;

  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length === 0) {
    return NextResponse.json({ error: "Empty upload body" }, { status: 400 });
  }

  const artifact = await createArtifactFromBytes({
    workspaceId: "ws_default",
    userId: "user_default",
    filename,
    folder,
    mimeType,
    data: bytes,
    actor: "mcp",
  });

  return NextResponse.json({ artifact }, { status: 201 });
}

export const PUT = handleSignedUpload;
export const POST = handleSignedUpload;
