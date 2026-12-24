import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { getTaskById } from "@/lib/services/tasks";
import { listArtifacts } from "@/lib/services/artifacts";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;

  const task = await getTaskById(id, auth.workspaceId);
  if (!task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  const artifacts = await listArtifacts({
    workspaceId: auth.workspaceId,
    taskId: id,
  });

  return NextResponse.json({ task, artifacts });
}
