import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/api/auth";
import { createArtifactFromBytes, listArtifacts } from "@/lib/services/artifacts";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(req.url);
  const taskId = searchParams.get("taskId") || undefined;
  const limit = Number(searchParams.get("limit") || 100);

  const artifacts = await listArtifacts({
    workspaceId: auth.workspaceId,
    taskId,
    limit: Math.min(200, Math.max(1, limit)),
  });
  return NextResponse.json({ artifacts });
}

const CreateArtifactJsonSchema = z.object({
  filename: z.string().min(1),
  folder: z.string().optional(),
  mimeType: z.string().optional(),
  content: z.string(),
  encoding: z.enum(["utf8", "base64"]).default("utf8"),
});

export async function POST(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;

  const contentType = req.headers.get("content-type") || "";

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Missing 'file' field in multipart form data" },
        { status: 400 }
      );
    }
    const folder = form.get("folder")?.toString() || "";
    const arrayBuf = await file.arrayBuffer();
    const artifact = await createArtifactFromBytes({
      workspaceId: auth.workspaceId,
      userId: auth.userId,
      filename: file.name,
      folder,
      mimeType: file.type || undefined,
      data: Buffer.from(arrayBuf),
      actor: auth.actor,
    });
    return NextResponse.json({ artifact }, { status: 201 });
  }

  const body = await req.json().catch(() => null);
  const parsed = CreateArtifactJsonSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const data =
    parsed.data.encoding === "base64"
      ? Buffer.from(parsed.data.content, "base64")
      : Buffer.from(parsed.data.content, "utf8");

  const artifact = await createArtifactFromBytes({
    workspaceId: auth.workspaceId,
    userId: auth.userId,
    filename: parsed.data.filename,
    folder: parsed.data.folder,
    mimeType: parsed.data.mimeType,
    data,
    actor: auth.actor,
  });

  return NextResponse.json({ artifact }, { status: 201 });
}
