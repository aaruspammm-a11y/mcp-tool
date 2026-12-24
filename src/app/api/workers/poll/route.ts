import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { claimNextTask } from "@/lib/services/tasks";
import { heartbeatWorker } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

const PollSchema = z.object({
  workerId: z.string().min(1),
  workerType: z.enum(["cloud", "local-mac"]),
});

export async function POST(req: Request) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = PollSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const task = await claimNextTask(parsed.data.workerId, parsed.data.workerType);
  await heartbeatWorker({
    id: parsed.data.workerId,
    status: task ? "busy" : "online",
    currentTaskId: task ? task.id : null,
  });

  return NextResponse.json({ task });
}
