import { NextResponse } from "next/server";
import { verifyArtifactToken } from "@/lib/security";
import { requireApiAuth } from "@/lib/api/auth";
import { getArtifactById } from "@/lib/services/artifacts";
import { getArtifactBytes } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const { searchParams } = new URL(req.url);
  const expires = Number(searchParams.get("expires") || 0);
  const token = searchParams.get("token") || "";

  let workspaceId = "ws_default";
  const hasValidSignedToken =
    token && verifyArtifactToken(id, "download", expires, token);

  if (!hasValidSignedToken) {
    const auth = requireApiAuth(req);
    if (auth instanceof NextResponse) return auth;
    workspaceId = auth.workspaceId;
  }

  const artifact = await getArtifactById(id, workspaceId);
  if (!artifact) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }

  const bytes = await getArtifactBytes(
    artifact.storageKey,
    artifact.storageBackend
  );
  const inline =
    artifact.mimeType.startsWith("image/") ||
    artifact.mimeType === "application/pdf" ||
    artifact.mimeType.startsWith("text/") ||
    artifact.mimeType.startsWith("video/") ||
    artifact.mimeType.startsWith("audio/");

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": artifact.mimeType,
      "Content-Length": String(bytes.length),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${artifact.filename.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=300",
    },
  });
}
