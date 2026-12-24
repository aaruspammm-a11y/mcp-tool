import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { getWorkspaceCapabilities } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const capabilities = await getWorkspaceCapabilities();
  return NextResponse.json(capabilities);
}
