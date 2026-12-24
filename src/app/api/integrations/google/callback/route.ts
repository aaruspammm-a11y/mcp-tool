import { NextResponse } from "next/server";
import { getPublicAppUrl } from "@/lib/security/oauth";
import {
  getGoogleDriveConfig,
  saveGoogleDriveConfig,
} from "@/lib/services/googleDrive";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const error = searchParams.get("error");
  const appUrl = getPublicAppUrl(req);

  if (error || !code) {
    return NextResponse.redirect(
      `${appUrl}/?google_error=${encodeURIComponent(error || "missing_code")}`,
      302
    );
  }

  const cfg = await getGoogleDriveConfig();
  if (!cfg?.clientId || !cfg?.clientSecret) {
    return NextResponse.redirect(`${appUrl}/?google_error=missing_config`, 302);
  }

  const redirectUri = `${appUrl}/api/integrations/google/callback`;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenData.access_token) {
    return NextResponse.redirect(
      `${appUrl}/?google_error=${encodeURIComponent(
        tokenData.error_description || "token_exchange_failed"
      )}`,
      302
    );
  }

  let email: string | undefined;
  try {
    const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const user = (await userRes.json()) as { email?: string };
    email = user.email;
  } catch {
    // optional
  }

  await saveGoogleDriveConfig({
    refreshToken: tokenData.refresh_token || cfg.refreshToken,
    email: email || cfg.email,
    connectedAt: new Date().toISOString(),
  });

  return NextResponse.redirect(`${appUrl}/?google_connected=1`, 302);
}
