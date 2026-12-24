import { NextResponse } from "next/server";
import { verifyArtifactToken } from "@/lib/security";
import { createArtifactFromBytes } from "@/lib/services/artifacts";

export const dynamic = "force-dynamic";

async function handleSignedUpload(req: Request) {
  const { searchParams } = new URL(req.url);
  const uploadId = searchParams.get("uploadId") || "";
  const expires = Number(searchParams.get("expires") || 0);
  const token = searchParams.get("token") || "";

  if (!uploadId || !token || !verifyArtifactToken(uploadId, "upload", expires, token)) {
    return NextResponse.json(
      { error: "Invalid or expired upload signature" },
      { status: 401 }
    );
  }

  const filename =
    searchParams.get("filename") ||
    req.headers.get("x-filename") ||
    `upload_${uploadId}.bin`;
  const folder = searchParams.get("folder") || req.headers.get("x-folder") || "";
  const mimeType = req.headers.get("content-type") || undefined;

  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length === 0) {
    return NextResponse.json({ error: "Empty upload body" }, { status: 400 });
  }

  const artifact = await createArtifactFromBytes({
    workspaceId: "ws_default",
    userId: "user_default",
    filename,
    folder,
    mimeType,
    data: bytes,
    actor: "mcp",
  });

  return NextResponse.json({ artifact }, { status: 201 });
}

export const PUT = handleSignedUpload;
export const POST = handleSignedUpload;
