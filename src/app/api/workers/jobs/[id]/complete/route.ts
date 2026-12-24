import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { createArtifactFromBytes, getArtifactById } from "@/lib/services/artifacts";
import { completeTask, getTaskById } from "@/lib/services/tasks";
import { heartbeatWorker } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

const CompleteSchema = z.object({
  workerId: z.string().min(1),
  status: z.enum(["completed", "failed", "cancelled"]),
  exitCode: z.number().nullable().optional(),
  durationMs: z.number().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  result: z.record(z.unknown()).optional(),
  artifacts: z
    .array(
      z.object({
        filename: z.string().min(1),
        mimeType: z.string().optional(),
        contentBase64: z.string(),
        metadata: z.record(z.unknown()).optional(),
      })
    )
    .optional(),
  preUploadedArtifactIds: z.array(z.string()).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;
  const { id } = await context.params;

  const task = await getTaskById(id);
  if (!task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  const body = await req.json().catch(() => null);
  const parsed = CompleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const createdArtifacts = [];
  if (parsed.data.preUploadedArtifactIds) {
    for (const artId of parsed.data.preUploadedArtifactIds) {
      const existing = await getArtifactById(artId, task.workspaceId);
      if (existing) createdArtifacts.push(existing);
    }
  }
  if (parsed.data.artifacts) {
    for (const item of parsed.data.artifacts) {
      const bytes = Buffer.from(item.contentBase64, "base64");
      const art = await createArtifactFromBytes({
        workspaceId: task.workspaceId,
        userId: task.userId,
        taskId: task.id,
        filename: item.filename,
        mimeType: item.mimeType,
        data: bytes,
        metadata: item.metadata,
        actor: "worker",
      });
      createdArtifacts.push(art);
    }
  }

  await completeTask(id, {
    status: parsed.data.status,
    exitCode: parsed.data.exitCode ?? null,
    durationMs: parsed.data.durationMs ?? null,
    errorMessage: parsed.data.errorMessage ?? null,
    result: {
      ...(parsed.data.result ?? {}),
      artifactIds: createdArtifacts.map((a) => a.id),
      artifacts: createdArtifacts.map((a) => ({
        id: a.id,
        filename: a.filename,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
      })),
    },
  });

  await heartbeatWorker({
    id: parsed.data.workerId,
    status: "online",
    currentTaskId: null,
  });

  return NextResponse.json({
    ok: true,
    artifacts: createdArtifacts,
  });
}
