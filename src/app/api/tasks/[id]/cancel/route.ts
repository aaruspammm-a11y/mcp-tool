import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { cancelTask } from "@/lib/services/tasks";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;

  const result = await cancelTask(id, auth.workspaceId, auth.userId, auth.actor);
  if (!result.task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  return NextResponse.json(result);
}
