import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { inspectArtifact } from "@/lib/services/artifacts";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;

  const inspection = await inspectArtifact(id, auth.workspaceId);
  if (!inspection) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
  return NextResponse.json({ inspection });
}
