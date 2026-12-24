import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { getTaskById, getTaskLogs } from "@/lib/services/tasks";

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

  const { searchParams } = new URL(req.url);
  const stream = searchParams.get("stream") as
    | "stdout"
    | "stderr"
    | "system"
    | null;
  const offset = Number(searchParams.get("offset") || 0);
  const limit = Number(searchParams.get("limit") || 200);

  const result = await getTaskLogs(id, {
    stream: stream ?? undefined,
    offset: Math.max(0, offset),
    limit: Math.min(500, Math.max(1, limit)),
  });

  return NextResponse.json(result);
}
