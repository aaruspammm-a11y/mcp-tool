import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { getWorkspaceStatus } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const status = await getWorkspaceStatus(auth.workspaceId);
  return NextResponse.json(status);
}
