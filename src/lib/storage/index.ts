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

export interface StoredObjectResult {
  storageKey: string;
  storageBackend: "local" | "s3";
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
  storageBackend: "local" | "s3"
): Promise<Buffer> {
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
  storageBackend: "local" | "s3"
): Promise<void> {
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
  storageBackend: "local" | "s3",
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
