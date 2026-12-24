import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import {
  deleteArtifact,
  getArtifactWithDownloadUrl,
} from "@/lib/services/artifacts";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;

  const result = await getArtifactWithDownloadUrl(id, auth.workspaceId);
  if (!result) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
  return NextResponse.json(result);
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;

  const deleted = await deleteArtifact(
    id,
    auth.workspaceId,
    auth.userId,
    auth.actor
  );
  if (!deleted) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
  return NextResponse.json({ deleted: true, artifactId: id });
}
