import crypto from "node:crypto";
import path from "node:path";
import { verifyAccessToken } from "./oauth";

const DEFAULT_DEV_SECRET = "dev-secret-change-me";

function getSigningSecret(): string {
  return (
    process.env.ARTIFACT_SIGNING_SECRET ||
    process.env.MCP_SECRET_TOKEN ||
    DEFAULT_DEV_SECRET
  );
}

export function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function verifyMcpAuth(req: Request): {
  ok: boolean;
  userId: string;
  workspaceId: string;
  error?: string;
} {
  const expected = process.env.MCP_SECRET_TOKEN;
  if (!expected) {
    return {
      ok: false,
      userId: "",
      workspaceId: "",
      error: "MCP_SECRET_TOKEN is not configured on the server.",
    };
  }
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      userId: "",
      workspaceId: "",
      error: "Unauthorized: missing Bearer token.",
    };
  }
  if (safeCompare(token, expected)) {
    return {
      ok: true,
      userId: "user_default",
      workspaceId: "ws_default",
    };
  }
  const oauth = verifyAccessToken(token);
  if (oauth) {
    return {
      ok: true,
      userId: oauth.sub,
      workspaceId: oauth.workspaceId,
    };
  }
  return {
    ok: false,
    userId: "",
    workspaceId: "",
    error: "Unauthorized: invalid Bearer token.",
  };
}

export function verifyWorkerAuth(req: Request): boolean {
  const expected = process.env.WORKER_AUTH_TOKEN;
  if (!expected) return false;
  const token = extractBearerToken(req);
  if (!token) return false;
  return safeCompare(token, expected);
}

export function signArtifactToken(
  artifactId: string,
  action: "download" | "upload",
  expiresAtMs: number
): string {
  const payload = `${artifactId}:${action}:${expiresAtMs}`;
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(payload)
    .digest("hex");
}

export function verifyArtifactToken(
  artifactId: string,
  action: "download" | "upload",
  expiresAtMs: number,
  token: string
): boolean {
  if (!Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) {
    return false;
  }
  const expected = signArtifactToken(artifactId, action, expiresAtMs);
  return safeCompare(token, expected);
}

export function sanitizeFilename(raw: string): string {
  if (!raw || typeof raw !== "string") {
    throw new Error("Filename is required");
  }
  if (raw.includes("\0")) {
    throw new Error("Invalid filename: null byte detected");
  }
  const normalized = raw.replace(/\\/g, "/").trim();
  if (normalized.includes("..")) {
    throw new Error("Invalid filename: directory traversal ('..') is forbidden");
  }
  const base = path.posix.basename(normalized);
  if (!base || base === "." || base === "..") {
    throw new Error("Invalid filename");
  }
  return base;
}

export function sanitizeFolder(raw?: string): string {
  if (!raw || !raw.trim()) return "";
  if (raw.includes("\0")) {
    throw new Error("Invalid folder: null byte detected");
  }
  const normalized = raw.replace(/\\/g, "/").trim().replace(/^\/+|\/+$/g, "");
  if (normalized.includes("..")) {
    throw new Error("Invalid folder: directory traversal ('..') is forbidden");
  }
  const segments = normalized.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "." || seg === ".." || seg.startsWith(".")) {
      throw new Error(`Invalid folder segment: ${seg}`);
    }
  }
  return segments.join("/");
}

export function assertPathWithinRoot(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(rootDir, targetPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error("Path traversal detected: target escapes sandbox root");
  }
  return resolvedTarget;
}

export function scrubSandboxEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV || "production",
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin",
    LANG: process.env.LANG || "en_US.UTF-8",
    HOME: extra?.HOME || "/tmp",
    TMPDIR: extra?.TMPDIR || "/tmp",
    ...extra,
  };
}
