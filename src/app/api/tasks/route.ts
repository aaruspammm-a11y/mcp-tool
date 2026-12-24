import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/api/auth";
import { createTask, listTasks, TaskStatus } from "@/lib/services/tasks";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") as TaskStatus | null;
  const limit = Number(searchParams.get("limit") || 50);

  const tasks = await listTasks({
    workspaceId: auth.workspaceId,
    status: status ?? undefined,
    limit: Math.min(200, Math.max(1, limit)),
  });
  return NextResponse.json({ tasks });
}

const CreateTaskSchema = z.object({
  type: z.enum([
    "execute_code",
    "run_command",
    "process_file",
    "render_html",
    "render_video",
  ]),
  environment: z.enum([
    "python",
    "node",
    "bash",
    "media",
    "browser",
    "pdf",
    "svg",
  ]),
  description: z.string().optional(),
  payload: z.record(z.unknown()),
  targetWorkerType: z.enum(["any", "cloud", "local-mac"]).optional(),
});

export async function POST(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;

  const body = await req.json().catch(() => null);
  const parsed = CreateTaskSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const task = await createTask({
    workspaceId: auth.workspaceId,
    userId: auth.userId,
    type: parsed.data.type,
    environment: parsed.data.environment,
    description: parsed.data.description,
    payload: parsed.data.payload,
    targetWorkerType: parsed.data.targetWorkerType,
    actor: auth.actor,
  });

  return NextResponse.json({ task }, { status: 201 });
}
