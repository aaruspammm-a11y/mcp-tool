import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { verifyArtifact } from "@/lib/services/artifacts";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;

  const body = await req.json().catch(() => ({}));
  const result = await verifyArtifact({
    artifactId: id,
    workspaceId: auth.workspaceId,
    expectedFormat: body.expectedFormat,
    expectedWidth: body.expectedWidth,
    expectedHeight: body.expectedHeight,
    minDurationSeconds: body.minDurationSeconds,
    maxDurationSeconds: body.maxDurationSeconds,
    minPageCount: body.minPageCount,
    requireNonEmpty: body.requireNonEmpty,
  });

  if (!result) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
  return NextResponse.json(result);
}
