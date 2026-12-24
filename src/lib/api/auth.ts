import { NextResponse } from "next/server";
import { extractBearerToken, safeCompare, verifyWorkerAuth } from "@/lib/security";

export interface AuthContext {
  userId: string;
  workspaceId: string;
  actor: "mcp" | "dashboard";
}

export function requireApiAuth(req: Request): AuthContext | NextResponse {
  const token = extractBearerToken(req);
  const expectedMcp = process.env.MCP_SECRET_TOKEN;

  if (token) {
    if (!expectedMcp || !safeCompare(token, expectedMcp)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return {
      userId: "user_default",
      workspaceId: "ws_default",
      actor: "mcp",
    };
  }

  // Allow same-origin dashboard requests in local/configured single-tenant mode
  const host = req.headers.get("host") || "";
  const origin = req.headers.get("origin") || "";
  const referer = req.headers.get("referer") || "";
  const isSameOrigin =
    (origin && origin.includes(host)) ||
    (referer && referer.includes(host)) ||
    req.headers.get("sec-fetch-site") === "same-origin";

  if (isSameOrigin) {
    return {
      userId: "user_default",
      workspaceId: "ws_default",
      actor: "dashboard",
    };
  }

  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export function requireWorkerAuth(req: Request): NextResponse | null {
  if (!verifyWorkerAuth(req)) {
    return NextResponse.json({ error: "Unauthorized worker" }, { status: 401 });
  }
  return null;
}
