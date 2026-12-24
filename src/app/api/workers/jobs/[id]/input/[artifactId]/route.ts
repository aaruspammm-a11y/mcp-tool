import { NextResponse } from "next/server";
import { requireWorkerAuth } from "@/lib/api/auth";
import { readArtifactContent } from "@/lib/services/artifacts";
import { getTaskById } from "@/lib/services/tasks";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string; artifactId: string }> }
) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;
  const { id, artifactId } = await context.params;

  const task = await getTaskById(id);
  if (!task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  const loaded = await readArtifactContent(artifactId, task.workspaceId);
  if (!loaded) {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }

  return new NextResponse(new Uint8Array(loaded.bytes), {
    status: 200,
    headers: {
      "Content-Type": loaded.artifact.mimeType,
      "X-Artifact-Filename": loaded.artifact.filename,
    },
  });
}
