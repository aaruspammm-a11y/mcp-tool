import { NextResponse } from "next/server";
import { getPublicAppUrl } from "@/lib/security/oauth";
import { getGoogleDriveConfig } from "@/lib/services/googleDrive";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const cfg = await getGoogleDriveConfig();
  if (!cfg?.clientId || !cfg?.clientSecret) {
    return NextResponse.json(
      { error: "Save Google OAuth Client ID and Secret first in Settings." },
      { status: 400 }
    );
  }

  const redirectUri = `${getPublicAppUrl(req)}/api/integrations/google/callback`;
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", cfg.clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set(
    "scope",
    "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email"
  );
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");

  return NextResponse.redirect(authUrl.toString(), 302);
}
