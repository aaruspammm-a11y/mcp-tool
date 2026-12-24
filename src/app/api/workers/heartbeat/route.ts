import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { heartbeatWorker } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

const HeartbeatSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["online", "busy", "paused"]).optional(),
  currentTaskId: z.string().nullable().optional(),
});

export async function POST(req: Request) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = HeartbeatSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  await heartbeatWorker(parsed.data);
  return NextResponse.json({ ok: true });
}
