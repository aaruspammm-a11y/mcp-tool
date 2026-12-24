import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import {
  disconnectGoogleDrive,
  getGoogleDriveConfig,
} from "@/lib/services/googleDrive";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;

  const cfg = await getGoogleDriveConfig();
  return NextResponse.json({
    configured: Boolean(cfg?.clientId && cfg?.clientSecret),
    connected: Boolean(cfg?.refreshToken),
    email: cfg?.email ?? null,
    connectedAt: cfg?.connectedAt ?? null,
    clientId: cfg?.clientId ?? "",
  });
}

export async function DELETE(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;

  await disconnectGoogleDrive();
  return NextResponse.json({ disconnected: true });
}
