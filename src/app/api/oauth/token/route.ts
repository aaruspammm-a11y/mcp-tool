import { NextResponse } from "next/server";
import {
  createAccessToken,
  verifyAuthorizationCode,
  verifyPkceS256,
} from "@/lib/security/oauth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const contentType = req.headers.get("content-type") || "";
  let params: Record<string, string> = {};

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const text = await req.text();
    const sp = new URLSearchParams(text);
    sp.forEach((v, k) => {
      params[k] = v;
    });
  } else {
    params = (await req.json().catch(() => ({}))) as Record<string, string>;
  }

  if (params.grant_type !== "authorization_code") {
    return NextResponse.json(
      { error: "unsupported_grant_type" },
      { status: 400 }
    );
  }

  const payload = verifyAuthorizationCode(params.code || "");
  if (!payload) {
    return NextResponse.json({ error: "invalid_grant" }, { status: 400 });
  }

  if (payload.codeChallenge) {
    const verifier = params.code_verifier || "";
    if (!verifier || !verifyPkceS256(verifier, payload.codeChallenge)) {
      return NextResponse.json(
        { error: "invalid_grant", error_description: "PKCE verification failed" },
        { status: 400 }
      );
    }
  }

  const accessToken = createAccessToken(payload.scope);
  return NextResponse.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 30 * 24 * 60 * 60,
      scope: payload.scope,
    },
    {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}
