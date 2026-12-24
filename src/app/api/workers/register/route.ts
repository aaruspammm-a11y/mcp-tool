import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { registerWorker, WorkerCapabilities } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

const RegisterSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  workerType: z.enum(["cloud", "local-mac"]),
  hostname: z.string().optional(),
  platform: z.string().optional(),
  capabilities: z.record(z.unknown()),
  allowedFolders: z.array(z.string()).optional(),
  allowedApps: z.array(z.string()).optional(),
});

export async function POST(req: Request) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = RegisterSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const worker = await registerWorker({
    ...parsed.data,
    capabilities: parsed.data.capabilities as unknown as WorkerCapabilities,
  });
  return NextResponse.json({ worker });
}
