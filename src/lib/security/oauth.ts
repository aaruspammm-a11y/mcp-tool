import crypto from "node:crypto";

function getOAuthSecret(): string {
  return (
    process.env.MCP_SECRET_TOKEN ||
    process.env.ADMIN_SESSION_SECRET ||
    "dev-oauth-secret-change-me"
  );
}

export function getPublicAppUrl(req?: Request): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  }
  if (req) {
    const url = new URL(req.url);
    return `${url.protocol}//${url.host}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

function signPayload(payload: object): string {
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getOAuthSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

function verifySignedPayload<T>(token: string): T | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto
    .createHmac("sha256", getOAuthSecret())
    .update(data)
    .digest("base64url");
  const bufA = Buffer.from(sig);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export interface AuthCodePayload {
  kind: "code";
  clientId: string;
  redirectUri: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  scope: string;
  exp: number;
}

export interface AccessTokenPayload {
  kind: "access_token";
  sub: string;
  workspaceId: string;
  scope: string;
  exp: number;
}

export function createAuthorizationCode(
  params: Omit<AuthCodePayload, "kind" | "exp">
): string {
  return signPayload({
    kind: "code",
    ...params,
    exp: Date.now() + 5 * 60 * 1000,
  });
}

export function verifyAuthorizationCode(
  code: string
): AuthCodePayload | null {
  const parsed = verifySignedPayload<AuthCodePayload>(code);
  if (!parsed || parsed.kind !== "code" || Date.now() > parsed.exp) {
    return null;
  }
  return parsed;
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  const hash = crypto.createHash("sha256").update(verifier).digest("base64url");
  return hash === challenge;
}

export function createAccessToken(scope = "mcp:tools"): string {
  return signPayload({
    kind: "access_token",
    sub: "user_default",
    workspaceId: "ws_default",
    scope,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  const parsed = verifySignedPayload<AccessTokenPayload>(token);
  if (!parsed || parsed.kind !== "access_token" || Date.now() > parsed.exp) {
    return null;
  }
  return parsed;
}
