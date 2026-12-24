import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { and, desc, eq, isNull } from "drizzle-orm";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { getDbConnection } from "@/lib/db";
import { ensureSeeded } from "@/lib/db/seed";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";
import { sanitizeFilename, sanitizeFolder } from "@/lib/security";
import {
  deleteArtifactBytes,
  getArtifactBytes,
  getSignedDownloadUrl,
  putArtifactBytes,
} from "@/lib/storage";
import { inferMimeType } from "./mime";
import { recordAuditEvent } from "./audit";

const execFileAsync = promisify(execFile);

export interface ArtifactRecord {
  id: string;
  workspaceId: string;
  userId: string;
  taskId: string | null;
  filename: string;
  folder: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  storageBackend: "local" | "s3" | "firestore" | "turso";
  checksumSha256: string | null;
  previewArtifactId: string | null;
  metadata: Record<string, unknown> | null;
  verificationStatus: string;
  verification: Record<string, unknown> | null;
  createdAt: string;
}

function mapArtifactRow(row: {
  id: string;
  workspaceId: string;
  userId: string;
  taskId: string | null;
  filename: string;
  folder: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  storageBackend: string;
  checksumSha256: string | null;
  previewArtifactId: string | null;
  metadataJson: string | null;
  verificationStatus: string;
  verificationJson: string | null;
  createdAt: Date;
}): ArtifactRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    taskId: row.taskId,
    filename: row.filename,
    folder: row.folder,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    storageKey: row.storageKey,
    storageBackend: row.storageBackend as "local" | "s3" | "firestore" | "turso",
    checksumSha256: row.checksumSha256,
    previewArtifactId: row.previewArtifactId,
    metadata: row.metadataJson ? JSON.parse(row.metadataJson) : null,
    verificationStatus: row.verificationStatus,
    verification: row.verificationJson ? JSON.parse(row.verificationJson) : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createArtifactFromBytes(params: {
  workspaceId: string;
  userId: string;
  taskId?: string | null;
  filename: string;
  folder?: string;
  mimeType?: string;
  data: Buffer;
  previewArtifactId?: string | null;
  metadata?: Record<string, unknown>;
  actor?: "mcp" | "dashboard" | "worker" | "system";
}): Promise<ArtifactRecord> {
  await ensureSeeded();
  const safeName = sanitizeFilename(params.filename);
  const safeFolder = sanitizeFolder(params.folder);
  const maxBytes = Number(process.env.MAX_ARTIFACT_SIZE_BYTES || 104857600);
  if (params.data.length > maxBytes) {
    throw new Error(
      `Artifact exceeds maximum allowed size (${params.data.length} > ${maxBytes} bytes)`
    );
  }

  const mimeType = inferMimeType(safeName, params.mimeType);
  const artifactId = `art_${crypto.randomUUID()}`;
  const stored = await putArtifactBytes(
    params.workspaceId,
    artifactId,
    safeName,
    params.data,
    mimeType
  );

  const now = new Date();
  const record: ArtifactRecord = {
    id: artifactId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    taskId: params.taskId ?? null,
    filename: safeName,
    folder: safeFolder,
    mimeType,
    sizeBytes: stored.sizeBytes,
    storageKey: stored.storageKey,
    storageBackend: stored.storageBackend,
    checksumSha256: stored.checksumSha256,
    previewArtifactId: params.previewArtifactId ?? null,
    metadata: params.metadata ?? null,
    verificationStatus: "unverified",
    verification: null,
    createdAt: now.toISOString(),
  };

  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("artifacts").doc(artifactId).set({
      ...record,
      deletedAt: null,
    });
  } else {
    const { db, schema } = getDbConnection();
    await db.insert(schema.artifacts).values({
      id: artifactId,
      workspaceId: params.workspaceId,
      userId: params.userId,
      taskId: params.taskId ?? null,
      filename: safeName,
      folder: safeFolder,
      mimeType,
      sizeBytes: stored.sizeBytes,
      storageKey: stored.storageKey,
      storageBackend: stored.storageBackend,
      checksumSha256: stored.checksumSha256,
      previewArtifactId: params.previewArtifactId ?? null,
      metadataJson: params.metadata ? JSON.stringify(params.metadata) : null,
      verificationStatus: "unverified",
      createdAt: now,
    });
  }

  await recordAuditEvent({
    workspaceId: params.workspaceId,
    userId: params.userId,
    actor: params.actor ?? "system",
    action: "artifact.created",
    resourceType: "artifact",
    resourceId: artifactId,
    details: { filename: safeName, sizeBytes: stored.sizeBytes, mimeType },
  });

  return record;
}

export async function listArtifacts(params: {
  workspaceId: string;
  taskId?: string;
  limit?: number;
}): Promise<ArtifactRecord[]> {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb
      .collection("artifacts")
      .where("workspaceId", "==", params.workspaceId)
      .get();
    let docs = snap.docs
      .map((d) => d.data() as ArtifactRecord & { deletedAt?: string | null })
      .filter((d) => !d.deletedAt);
    if (params.taskId) {
      docs = docs.filter((d) => d.taskId === params.taskId);
    }
    docs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return docs.slice(0, params.limit ?? 100);
  }
  const { db, schema } = getDbConnection();
  const conditions = [
    eq(schema.artifacts.workspaceId, params.workspaceId),
    isNull(schema.artifacts.deletedAt),
  ];
  if (params.taskId) {
    conditions.push(eq(schema.artifacts.taskId, params.taskId));
  }

  const rows = await db
    .select()
    .from(schema.artifacts)
    .where(and(...conditions))
    .orderBy(desc(schema.artifacts.createdAt))
    .limit(params.limit ?? 100);

  return rows.map(mapArtifactRow);
}

export async function getArtifactById(
  artifactId: string,
  workspaceId?: string
): Promise<ArtifactRecord | null> {
  await ensureSeeded();
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const snap = await fsDb.collection("artifacts").doc(artifactId).get();
    if (!snap.exists) return null;
    const data = snap.data() as ArtifactRecord & { deletedAt?: string | null };
    if (data.deletedAt) return null;
    if (workspaceId && data.workspaceId !== workspaceId) return null;
    return data;
  }
  const { db, schema } = getDbConnection();
  const conditions = [
    eq(schema.artifacts.id, artifactId),
    isNull(schema.artifacts.deletedAt),
  ];
  if (workspaceId) {
    conditions.push(eq(schema.artifacts.workspaceId, workspaceId));
  }
  const rows = await db
    .select()
    .from(schema.artifacts)
    .where(and(...conditions))
    .limit(1);

  if (rows.length === 0) return null;
  return mapArtifactRow(rows[0]);
}

export async function getArtifactWithDownloadUrl(
  artifactId: string,
  workspaceId: string,
  ttlSeconds = 3600
) {
  const artifact = await getArtifactById(artifactId, workspaceId);
  if (!artifact) return null;

  const download = await getSignedDownloadUrl(
    artifact.id,
    artifact.storageKey,
    artifact.storageBackend,
    ttlSeconds
  );

  let previewUrl: string | null = null;
  if (artifact.previewArtifactId) {
    const preview = await getArtifactById(artifact.previewArtifactId, workspaceId);
    if (preview) {
      const signedPreview = await getSignedDownloadUrl(
        preview.id,
        preview.storageKey,
        preview.storageBackend,
        ttlSeconds
      );
      previewUrl = signedPreview.url;
    }
  } else if (
    artifact.mimeType.startsWith("image/") ||
    artifact.mimeType === "application/pdf" ||
    artifact.mimeType.startsWith("text/html")
  ) {
    previewUrl = download.url;
  }

  return {
    artifact,
    downloadUrl: download.url,
    previewUrl,
    expiresAt: download.expiresAt,
  };
}

export async function readArtifactContent(
  artifactId: string,
  workspaceId: string
): Promise<{ artifact: ArtifactRecord; bytes: Buffer } | null> {
  const artifact = await getArtifactById(artifactId, workspaceId);
  if (!artifact) return null;
  const bytes = await getArtifactBytes(
    artifact.storageKey,
    artifact.storageBackend
  );
  return { artifact, bytes };
}

function countSvgElements(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  if (Array.isArray(node)) {
    return node.reduce((sum, item) => sum + countSvgElements(item), 0);
  }
  let count = 0;
  for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
    if (key.startsWith("@_") || key === "#text" || key.startsWith("?")) continue;
    if (Array.isArray(val)) {
      count += val.length + countSvgElements(val);
    } else if (typeof val === "object" && val !== null) {
      count += 1 + countSvgElements(val);
    } else {
      count += 1;
    }
  }
  return count;
}

async function runFfprobe(bytes: Buffer, ext: string): Promise<Record<string, unknown>> {
  let ffprobePath: string | null = null;
  try {
    const mod = await import("ffprobe-static");
    ffprobePath = mod.path || (mod.default as { path?: string })?.path || null;
  } catch {
    ffprobePath = null;
  }
  if (!ffprobePath) {
    throw new Error("ffprobe binary is not available in this environment");
  }

  const tmpFile = path.join(os.tmpdir(), `inspect_${crypto.randomUUID()}${ext}`);
  await fs.writeFile(tmpFile, bytes);
  try {
    const { stdout } = await execFileAsync(ffprobePath, [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      tmpFile,
    ]);
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find(
      (s: { codec_type?: string }) => s.codec_type === "video"
    );
    const audioStream = streams.find(
      (s: { codec_type?: string }) => s.codec_type === "audio"
    );

    let fps: number | null = null;
    if (videoStream?.r_frame_rate) {
      const [num, den] = String(videoStream.r_frame_rate).split("/").map(Number);
      if (num && den) fps = Number((num / den).toFixed(2));
    }

    return {
      formatName: parsed.format?.format_name ?? null,
      durationSeconds: parsed.format?.duration
        ? Number(Number(parsed.format.duration).toFixed(3))
        : null,
      bitRate: parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : null,
      width: videoStream?.width ?? null,
      height: videoStream?.height ?? null,
      fps,
      videoCodec: videoStream?.codec_name ?? null,
      audioCodec: audioStream?.codec_name ?? null,
      hasAudio: Boolean(audioStream),
      hasVideo: Boolean(videoStream),
    };
  } finally {
    await fs.rm(tmpFile, { force: true });
  }
}

export async function inspectArtifact(
  artifactId: string,
  workspaceId: string
): Promise<Record<string, unknown> | null> {
  const loaded = await readArtifactContent(artifactId, workspaceId);
  if (!loaded) return null;
  const { artifact, bytes } = loaded;

  const inspection: Record<string, unknown> = {
    artifactId: artifact.id,
    filename: artifact.filename,
    mimeType: artifact.mimeType,
    sizeBytes: artifact.sizeBytes,
    checksumSha256: artifact.checksumSha256,
  };

  try {
    if (artifact.mimeType === "image/svg+xml" || artifact.filename.endsWith(".svg")) {
      const text = bytes.toString("utf8");
      const validResult = XMLValidator.validate(text);
      const xmlValid = validResult === true;
      let viewBox: string | null = null;
      let width: string | null = null;
      let height: string | null = null;
      let elementCount = 0;
      let containsEmbeddedRaster = false;

      if (xmlValid) {
        const parser = new XMLParser({ ignoreAttributes: false });
        const doc = parser.parse(text);
        const svgNode = doc?.svg;
        if (svgNode && typeof svgNode === "object") {
          viewBox = svgNode["@_viewBox"] ?? null;
          width = svgNode["@_width"] ?? null;
          height = svgNode["@_height"] ?? null;
          elementCount = countSvgElements(svgNode);
        }
        containsEmbeddedRaster = /<image[\s>]/i.test(text) && /data:image\//i.test(text);
      }

      inspection.kind = "svg";
      inspection.xmlValid = xmlValid;
      inspection.xmlError = xmlValid ? null : validResult;
      inspection.viewBox = viewBox;
      inspection.width = width;
      inspection.height = height;
      inspection.elementCount = elementCount;
      inspection.containsEmbeddedRaster = containsEmbeddedRaster;
    } else if (artifact.mimeType.startsWith("image/")) {
      const meta = await sharp(bytes).metadata();
      inspection.kind = "image";
      inspection.width = meta.width ?? null;
      inspection.height = meta.height ?? null;
      inspection.format = meta.format ?? null;
      inspection.hasAlpha = Boolean(meta.hasAlpha);
      inspection.channels = meta.channels ?? null;
      inspection.space = meta.space ?? null;
    } else if (artifact.mimeType === "application/pdf") {
      const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const pages = pdfDoc.getPages().map((p, idx) => {
        const { width, height } = p.getSize();
        return { page: idx + 1, width: Math.round(width), height: Math.round(height) };
      });
      inspection.kind = "pdf";
      inspection.validPdf = true;
      inspection.pageCount = pdfDoc.getPageCount();
      inspection.pages = pages;
      inspection.title = pdfDoc.getTitle() ?? null;
    } else if (
      artifact.mimeType.startsWith("video/") ||
      artifact.mimeType.startsWith("audio/")
    ) {
      const ext = path.extname(artifact.filename) || ".mp4";
      const media = await runFfprobe(bytes, ext);
      inspection.kind = artifact.mimeType.startsWith("video/") ? "video" : "audio";
      Object.assign(inspection, media);
    } else if (
      artifact.mimeType.startsWith("text/") ||
      artifact.mimeType.includes("json") ||
      artifact.mimeType.includes("javascript") ||
      artifact.mimeType.includes("typescript")
    ) {
      const text = bytes.toString("utf8");
      inspection.kind = "text";
      inspection.lineCount = text.split("\n").length;
      inspection.charCount = text.length;
      inspection.previewText = text.slice(0, 2000);
      if (artifact.filename.endsWith(".json")) {
        try {
          JSON.parse(text);
          inspection.jsonValid = true;
        } catch (err) {
          inspection.jsonValid = false;
          inspection.jsonError = err instanceof Error ? err.message : String(err);
        }
      }
    } else {
      inspection.kind = "binary";
    }
  } catch (err) {
    inspection.inspectionError = err instanceof Error ? err.message : String(err);
  }

  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("artifacts").doc(artifact.id).update({ metadata: inspection });
  } else {
    const { db, schema } = getDbConnection();
    await db
      .update(schema.artifacts)
      .set({ metadataJson: JSON.stringify(inspection) })
      .where(eq(schema.artifacts.id, artifact.id));
  }

  return inspection;
}

export async function verifyArtifact(params: {
  artifactId: string;
  workspaceId: string;
  expectedFormat?: string;
  expectedWidth?: number;
  expectedHeight?: number;
  minDurationSeconds?: number;
  maxDurationSeconds?: number;
  minPageCount?: number;
  requireNonEmpty?: boolean;
}): Promise<{
  verified: boolean;
  checks: Array<{ name: string; passed: boolean; details: string }>;
  inspection: Record<string, unknown>;
} | null> {
  const inspection = await inspectArtifact(params.artifactId, params.workspaceId);
  if (!inspection) return null;

  const checks: Array<{ name: string; passed: boolean; details: string }> = [];

  const sizeBytes = Number(inspection.sizeBytes || 0);
  if (params.requireNonEmpty !== false) {
    checks.push({
      name: "file_non_empty",
      passed: sizeBytes > 0,
      details: sizeBytes > 0 ? `Size is ${sizeBytes} bytes` : "File is empty (0 bytes)",
    });
  }

  if (inspection.inspectionError) {
    checks.push({
      name: "file_readable",
      passed: false,
      details: String(inspection.inspectionError),
    });
  }

  if (inspection.kind === "svg") {
    checks.push({
      name: "svg_xml_valid",
      passed: Boolean(inspection.xmlValid),
      details: inspection.xmlValid ? "Valid XML/SVG" : String(inspection.xmlError),
    });
  }

  if (inspection.kind === "pdf") {
    checks.push({
      name: "pdf_valid",
      passed: Boolean(inspection.validPdf),
      details: inspection.validPdf
        ? `Valid PDF with ${inspection.pageCount} page(s)`
        : "PDF failed to parse",
    });
    if (params.minPageCount !== undefined) {
      const count = Number(inspection.pageCount || 0);
      checks.push({
        name: "pdf_min_pages",
        passed: count >= params.minPageCount,
        details: `Page count ${count} (required >= ${params.minPageCount})`,
      });
    }
  }

  if (params.expectedFormat) {
    const actualFmt = String(
      inspection.format || inspection.kind || inspection.mimeType || ""
    ).toLowerCase();
    const expected = params.expectedFormat.toLowerCase();
    const passed =
      actualFmt === expected ||
      String(inspection.mimeType || "").toLowerCase().includes(expected) ||
      String(inspection.filename || "").toLowerCase().endsWith(`.${expected}`);
    checks.push({
      name: "expected_format",
      passed,
      details: `Actual: ${actualFmt}, expected: ${expected}`,
    });
  }

  if (params.expectedWidth !== undefined) {
    const w = Number(inspection.width || 0);
    checks.push({
      name: "expected_width",
      passed: w === params.expectedWidth,
      details: `Actual width: ${w}, expected: ${params.expectedWidth}`,
    });
  }

  if (params.expectedHeight !== undefined) {
    const h = Number(inspection.height || 0);
    checks.push({
      name: "expected_height",
      passed: h === params.expectedHeight,
      details: `Actual height: ${h}, expected: ${params.expectedHeight}`,
    });
  }

  if (params.minDurationSeconds !== undefined) {
    const dur = Number(inspection.durationSeconds || 0);
    checks.push({
      name: "min_duration",
      passed: dur >= params.minDurationSeconds,
      details: `Duration: ${dur}s (required >= ${params.minDurationSeconds}s)`,
    });
  }

  if (params.maxDurationSeconds !== undefined) {
    const dur = Number(inspection.durationSeconds || 0);
    checks.push({
      name: "max_duration",
      passed: dur <= params.maxDurationSeconds,
      details: `Duration: ${dur}s (required <= ${params.maxDurationSeconds}s)`,
    });
  }

  const verified = checks.length > 0 && checks.every((c) => c.passed);
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("artifacts").doc(params.artifactId).update({
      verificationStatus: verified ? "passed" : "failed",
      verification: { verified, checks },
    });
  } else {
    const { db, schema } = getDbConnection();
    await db
      .update(schema.artifacts)
      .set({
        verificationStatus: verified ? "passed" : "failed",
        verificationJson: JSON.stringify({ verified, checks }),
      })
      .where(eq(schema.artifacts.id, params.artifactId));
  }

  return { verified, checks, inspection };
}

export async function deleteArtifact(
  artifactId: string,
  workspaceId: string,
  userId: string,
  actor: "mcp" | "dashboard" | "system" = "dashboard"
): Promise<boolean> {
  const artifact = await getArtifactById(artifactId, workspaceId);
  if (!artifact) return false;

  await deleteArtifactBytes(artifact.storageKey, artifact.storageBackend);
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    await fsDb.collection("artifacts").doc(artifact.id).update({
      deletedAt: new Date().toISOString(),
    });
  } else {
    const { db, schema } = getDbConnection();
    await db
      .update(schema.artifacts)
      .set({ deletedAt: new Date() })
      .where(eq(schema.artifacts.id, artifact.id));
  }

  await recordAuditEvent({
    workspaceId,
    userId,
    actor,
    action: "artifact.deleted",
    resourceType: "artifact",
    resourceId: artifact.id,
    details: { filename: artifact.filename },
  });

  return true;
}
