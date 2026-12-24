import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { signArtifactToken } from "@/lib/security";
import { ensureTursoSchema, getTursoClient, isTursoEnabled } from "@/lib/db/turso";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";

export interface StoredObjectResult {
  storageKey: string;
  storageBackend: "local" | "s3" | "firestore" | "turso";
  sizeBytes: number;
  checksumSha256: string;
}

function isS3Configured(): boolean {
  return Boolean(
    process.env.S3_BUCKET &&
      process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY
  );
}

function getS3Client(): S3Client {
  return new S3Client({
    region: process.env.S3_REGION || "auto",
    endpoint: process.env.S3_ENDPOINT || undefined,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
    forcePathStyle: Boolean(process.env.S3_ENDPOINT),
  });
}

function getLocalStorageRoot(): string {
  if (process.env.LOCAL_ARTIFACTS_DIR) {
    return path.resolve(process.env.LOCAL_ARTIFACTS_DIR);
  }
  if (process.env.VERCEL) {
    return "/tmp/mcp-artifacts";
  }
  return path.resolve(process.cwd(), ".data/artifacts");
}

function getAppBaseUrl(): string {
  if (process.env.APP_URL) {
    return process.env.APP_URL.replace(/\/+$/, "");
  }
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return "http://localhost:3000";
}

export async function putArtifactBytes(
  workspaceId: string,
  artifactId: string,
  filename: string,
  data: Buffer,
  mimeType: string
): Promise<StoredObjectResult> {
  const checksumSha256 = crypto.createHash("sha256").update(data).digest("hex");
  const storageKey = `${workspaceId}/${artifactId}/${filename}`;

  if (isS3Configured()) {
    const client = getS3Client();
    await client.send(
      new PutObjectCommand({
        Bucket: process.env.S3_BUCKET!,
        Key: storageKey,
        Body: data,
        ContentType: mimeType,
      })
    );
    return {
      storageKey,
      storageBackend: "s3",
      sizeBytes: data.length,
      checksumSha256,
    };
  }

  if (isTursoEnabled()) {
    await ensureTursoSchema();
    const client = getTursoClient();
    const chunkSize = 500_000;
    const totalChunks = Math.max(1, Math.ceil(data.length / chunkSize));
    await client.execute({
      sql: "INSERT OR REPLACE INTO artifact_blobs (artifact_id, storage_key, mime_type, size_bytes, total_chunks, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      args: [artifactId, storageKey, mimeType, data.length, totalChunks, Date.now()],
    });
    for (let i = 0; i < totalChunks; i++) {
      const slice = data.subarray(i * chunkSize, (i + 1) * chunkSize);
      await client.execute({
        sql: "INSERT OR REPLACE INTO artifact_chunks (artifact_id, chunk_index, data_base64) VALUES (?, ?, ?)",
        args: [artifactId, i, slice.toString("base64")],
      });
    }
    return {
      storageKey,
      storageBackend: "turso",
      sizeBytes: data.length,
      checksumSha256,
    };
  }

  if (isFirestoreEnabled()) {
    const db = getFirestoreDb();
    const chunkSize = 600_000;
    const totalChunks = Math.max(1, Math.ceil(data.length / chunkSize));
    const docRef = db.collection("artifact_blobs").doc(artifactId);
    await docRef.set({
      storageKey,
      mimeType,
      sizeBytes: data.length,
      totalChunks,
      createdAt: Date.now(),
    });
    for (let i = 0; i < totalChunks; i++) {
      const slice = data.subarray(i * chunkSize, (i + 1) * chunkSize);
      await docRef.collection("chunks").doc(String(i)).set({
        index: i,
        dataBase64: slice.toString("base64"),
      });
    }
    return {
      storageKey,
      storageBackend: "firestore",
      sizeBytes: data.length,
      checksumSha256,
    };
  }

  const root = getLocalStorageRoot();
  const fullPath = path.resolve(root, storageKey);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error("Invalid storage key");
  }
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, data);

  return {
    storageKey,
    storageBackend: "local",
    sizeBytes: data.length,
    checksumSha256,
  };
}

export async function getArtifactBytes(
  storageKey: string,
  storageBackend: "local" | "s3" | "firestore" | "turso"
): Promise<Buffer> {
  if (storageBackend === "turso") {
    await ensureTursoSchema();
    const client = getTursoClient();
    const parts = storageKey.split("/");
    const artifactId = parts[1] || storageKey;
    const res = await client.execute({
      sql: "SELECT data_base64 FROM artifact_chunks WHERE artifact_id = ? ORDER BY chunk_index ASC",
      args: [artifactId],
    });
    if (res.rows.length === 0) {
      throw new Error("Artifact blob not found in Turso");
    }
    return Buffer.concat(
      res.rows.map((r) => Buffer.from(String(r.data_base64), "base64"))
    );
  }
  if (storageBackend === "firestore") {
    const db = getFirestoreDb();
    const parts = storageKey.split("/");
    const artifactId = parts[1] || storageKey;
    const docRef = db.collection("artifact_blobs").doc(artifactId);
    const snap = await docRef.get();
    if (!snap.exists) throw new Error("Artifact blob not found in Firestore");
    const totalChunks = Number(snap.data()?.totalChunks || 1);
    const buffers: Buffer[] = [];
    for (let i = 0; i < totalChunks; i++) {
      const chunkSnap = await docRef.collection("chunks").doc(String(i)).get();
      const b64 = chunkSnap.data()?.dataBase64;
      if (b64) buffers.push(Buffer.from(b64, "base64"));
    }
    return Buffer.concat(buffers);
  }
  if (storageBackend === "s3") {
    const client = getS3Client();
    const resp = await client.send(
      new GetObjectCommand({
        Bucket: process.env.S3_BUCKET!,
        Key: storageKey,
      })
    );
    const bytes = await resp.Body?.transformToByteArray();
    if (!bytes) throw new Error("Empty S3 object body");
    return Buffer.from(bytes);
  }

  const root = getLocalStorageRoot();
  const fullPath = path.resolve(root, storageKey);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error("Invalid storage key");
  }
  return fs.readFile(fullPath);
}

export async function deleteArtifactBytes(
  storageKey: string,
  storageBackend: "local" | "s3" | "firestore" | "turso"
): Promise<void> {
  if (storageBackend === "turso") {
    await ensureTursoSchema();
    const client = getTursoClient();
    const parts = storageKey.split("/");
    const artifactId = parts[1] || storageKey;
    await client.execute({
      sql: "DELETE FROM artifact_chunks WHERE artifact_id = ?",
      args: [artifactId],
    });
    await client.execute({
      sql: "DELETE FROM artifact_blobs WHERE artifact_id = ?",
      args: [artifactId],
    });
    return;
  }
  if (storageBackend === "firestore") {
    const db = getFirestoreDb();
    const parts = storageKey.split("/");
    const artifactId = parts[1] || storageKey;
    const docRef = db.collection("artifact_blobs").doc(artifactId);
    const chunks = await docRef.collection("chunks").get();
    await Promise.all(chunks.docs.map((d) => d.ref.delete()));
    await docRef.delete();
    return;
  }
  if (storageBackend === "s3") {
    const client = getS3Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: process.env.S3_BUCKET!,
        Key: storageKey,
      })
    );
    return;
  }

  const root = getLocalStorageRoot();
  const fullPath = path.resolve(root, storageKey);
  if (!fullPath.startsWith(root + path.sep)) return;
  await fs.rm(fullPath, { force: true });
}

export async function getSignedDownloadUrl(
  artifactId: string,
  storageKey: string,
  storageBackend: "local" | "s3" | "firestore" | "turso",
  ttlSeconds = 3600
): Promise<{ url: string; expiresAt: string }> {
  const expiresAtMs = Date.now() + ttlSeconds * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();

  if (storageBackend === "s3" && isS3Configured()) {
    const client = getS3Client();
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: process.env.S3_BUCKET!,
        Key: storageKey,
      }),
      { expiresIn: ttlSeconds }
    );
    return { url, expiresAt };
  }

  const token = signArtifactToken(artifactId, "download", expiresAtMs);
  const url = `${getAppBaseUrl()}/api/artifacts/${encodeURIComponent(
    artifactId
  )}/download?expires=${expiresAtMs}&token=${token}`;
  return { url, expiresAt };
}

export function getSignedUploadUrl(
  uploadId: string,
  ttlSeconds = 900
): { url: string; expiresAt: string } {
  const expiresAtMs = Date.now() + ttlSeconds * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();
  const token = signArtifactToken(uploadId, "upload", expiresAtMs);
  const url = `${getAppBaseUrl()}/api/artifacts/upload?uploadId=${encodeURIComponent(
    uploadId
  )}&expires=${expiresAtMs}&token=${token}`;
  return { url, expiresAt };
}
