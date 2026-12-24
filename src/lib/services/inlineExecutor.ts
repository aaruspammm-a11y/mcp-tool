import {
  createArtifactFromBytes,
  readArtifactContent,
} from "@/lib/services/artifacts";
import {
  appendTaskLog,
  completeTask,
  getTaskById,
} from "@/lib/services/tasks";
import { createTaskSandbox, cleanupTaskSandbox } from "../../../worker/sandbox";
import {
  handleProcessFile,
  InputArtifactData,
} from "../../../worker/handlers/processFile";
import { handleRenderHtml } from "../../../worker/handlers/renderHtml";

export async function tryInlineExecution(
  taskId: string,
  workspaceId: string
): Promise<boolean> {
  const task = await getTaskById(taskId, workspaceId);
  if (!task || task.status !== "queued") return false;

  if (task.type !== "process_file" && task.type !== "render_html") {
    return false;
  }
  if (
    task.type === "render_html" &&
    String(task.payload.exportFormat || "html") !== "html"
  ) {
    return false;
  }

  const sandbox = await createTaskSandbox(task.id);
  try {
    await appendTaskLog(
      task.id,
      "system",
      "No external worker claimed job; executing inline on server runtime"
    );

    const onLog = (stream: "stdout" | "stderr" | "system", msg: string) => {
      void appendTaskLog(task.id, stream, msg);
    };

    let result;
    if (task.type === "render_html") {
      result = await handleRenderHtml({
        payload: task.payload,
        onLog,
      });
    } else {
      const inputIds = new Set<string>();
      if (task.payload.fileId) inputIds.add(String(task.payload.fileId));
      if (Array.isArray(task.payload.additionalFileIds)) {
        task.payload.additionalFileIds.forEach((id) => inputIds.add(String(id)));
      }

      const inputs: InputArtifactData[] = [];
      for (const artId of inputIds) {
        const loaded = await readArtifactContent(artId, workspaceId);
        if (loaded) {
          inputs.push({
            id: loaded.artifact.id,
            filename: loaded.artifact.filename,
            mimeType: loaded.artifact.mimeType,
            bytes: loaded.bytes,
          });
        }
      }

      // Allow generate_pdf directly from parameters.text / parameters.content without requiring an input file
      if (
        inputs.length === 0 &&
        task.payload.operation === "generate_pdf"
      ) {
        const params = (task.payload.parameters as Record<string, unknown>) || {};
        const fallbackText = String(
          params.text || params.content || params.title || "Generated PDF"
        );
        inputs.push({
          id: "inline_text",
          filename: "document.txt",
          mimeType: "text/plain",
          bytes: Buffer.from(fallbackText, "utf8"),
        });
      }

      result = await handleProcessFile({
        sandbox,
        payload: task.payload,
        inputs,
        onLog,
        isCancelled: async () => false,
      });
    }

    const createdArtifacts = [];
    for (const item of result.artifacts) {
      const art = await createArtifactFromBytes({
        workspaceId: task.workspaceId,
        userId: task.userId,
        taskId: task.id,
        filename: item.filename,
        data: item.data,
        metadata: item.metadata,
        actor: "system",
      });
      createdArtifacts.push(art);
    }

    await completeTask(task.id, {
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      errorMessage: result.errorMessage ?? null,
      result: {
        ...(result.result ?? {}),
        executedInline: true,
        artifactIds: createdArtifacts.map((a) => a.id),
      },
    });

    return true;
  } finally {
    await cleanupTaskSandbox(sandbox);
  }
}
