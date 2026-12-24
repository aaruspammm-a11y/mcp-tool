import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { getTaskById, updateTaskProgress } from "@/lib/services/tasks";

export const dynamic = "force-dynamic";

const ProgressSchema = z.object({
  stage: z.string().min(1),
  progress: z.number().min(0).max(100),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;
  const { id } = await context.params;

  const body = await req.json().catch(() => null);
  const parsed = ProgressSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  await updateTaskProgress(id, parsed.data.stage, parsed.data.progress);
  const task = await getTaskById(id);
  return NextResponse.json({
    ok: true,
    cancelRequested: Boolean(task?.cancelRequested),
  });
}
