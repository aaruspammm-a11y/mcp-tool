import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { appendTaskLog } from "@/lib/services/tasks";

export const dynamic = "force-dynamic";

const LogSchema = z.object({
  entries: z.array(
    z.object({
      stream: z.enum(["stdout", "stderr", "system"]),
      message: z.string(),
    })
  ),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;
  const { id } = await context.params;

  const body = await req.json().catch(() => null);
  const parsed = LogSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  for (const entry of parsed.data.entries) {
    await appendTaskLog(id, entry.stream, entry.message);
  }
  return NextResponse.json({ ok: true });
}
