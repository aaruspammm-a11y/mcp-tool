import { NextResponse } from "next/server";
import { safeCompare } from "@/lib/security";
import { createAuthorizationCode } from "@/lib/security/oauth";

export const dynamic = "force-dynamic";

function renderAuthorizeHtml(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  error?: string;
}) {
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Authorize MCP Workspace</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #09090b; color: #fafafa; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #111114; border: 1px solid #27272a; border-radius: 12px; padding: 28px; width: 100%; max-width: 420px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #a1a1aa; margin: 0 0 18px; line-height: 1.5; }
    label { display: block; font-size: 12px; font-weight: 600; margin-bottom: 6px; }
    input[type="password"] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #27272a; background: #18181b; color: #fafafa; font-size: 13px; margin-bottom: 14px; }
    button { width: 100%; padding: 10px 14px; border-radius: 8px; border: none; background: #2563eb; color: #fff; font-weight: 600; font-size: 13px; cursor: pointer; }
    button:hover { background: #3b82f6; }
    .err { background: rgba(244,63,94,.12); border: 1px solid rgba(244,63,94,.3); color: #fda4af; padding: 8px 10px; border-radius: 8px; font-size: 12px; margin-bottom: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize ChatGPT MCP Access</h1>
    <p>Enter your workspace <strong>MCP_SECRET_TOKEN</strong> (found in Vercel Environment Variables) to grant ChatGPT access to your execution workspace.</p>
    ${params.error ? `<div class="err">${esc(params.error)}</div>` : ""}
    <form method="POST" action="/api/oauth/authorize">
      <input type="hidden" name="client_id" value="${esc(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${esc(params.redirectUri)}" />
      <input type="hidden" name="state" value="${esc(params.state)}" />
      <input type="hidden" name="code_challenge" value="${esc(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${esc(params.codeChallengeMethod)}" />
      <input type="hidden" name="scope" value="${esc(params.scope)}" />
      <label for="token">MCP Secret Token</label>
      <input id="token" name="token" type="password" required placeholder="Paste MCP_SECRET_TOKEN" />
      <button type="submit">Approve &amp; Connect</button>
    </form>
  </div>
</body>
</html>`;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const clientId = searchParams.get("client_id") || "";
  const redirectUri = searchParams.get("redirect_uri") || "";
  const state = searchParams.get("state") || "";
  const codeChallenge = searchParams.get("code_challenge") || "";
  const codeChallengeMethod = searchParams.get("code_challenge_method") || "S256";
  const scope = searchParams.get("scope") || "mcp:tools";

  if (!redirectUri) {
    return NextResponse.json({ error: "Missing redirect_uri" }, { status: 400 });
  }

  return new Response(
    renderAuthorizeHtml({
      clientId,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod,
      scope,
    }),
    { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

export async function POST(req: Request) {
  const form = await req.formData();
  const clientId = String(form.get("client_id") || "");
  const redirectUri = String(form.get("redirect_uri") || "");
  const state = String(form.get("state") || "");
  const codeChallenge = String(form.get("code_challenge") || "");
  const codeChallengeMethod = String(form.get("code_challenge_method") || "S256");
  const scope = String(form.get("scope") || "mcp:tools");
  const token = String(form.get("token") || "").trim();

  const expected = process.env.MCP_SECRET_TOKEN || "";
  if (!expected || !token || !safeCompare(token, expected)) {
    return new Response(
      renderAuthorizeHtml({
        clientId,
        redirectUri,
        state,
        codeChallenge,
        codeChallengeMethod,
        scope,
        error: "Invalid MCP_SECRET_TOKEN. Check Vercel Environment Variables.",
      }),
      { status: 401, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
  }

  const code = createAuthorizationCode({
    clientId,
    redirectUri,
    codeChallenge: codeChallenge || undefined,
    codeChallengeMethod,
    scope,
  });

  const target = new URL(redirectUri);
  target.searchParams.set("code", code);
  if (state) target.searchParams.set("state", state);

  return NextResponse.redirect(target.toString(), 302);
}
