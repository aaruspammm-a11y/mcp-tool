import crypto from "node:crypto";
import os from "node:os";
import { probeWorkerCapabilities } from "./capabilities";
import {
  cleanupTaskSandbox,
  createTaskSandbox,
  writeSandboxFile,
} from "./sandbox";
import { handleExecuteCode, HandlerResult } from "./handlers/executeCode";
import { handleRunCommand } from "./handlers/runCommand";
import { handleProcessFile, InputArtifactData } from "./handlers/processFile";
import { handleRenderHtml } from "./handlers/renderHtml";
import { handleRenderVideo } from "./handlers/renderVideo";
import { handleEditVideo } from "./handlers/editVideo";
import { handleCompositeImage } from "./handlers/compositeImage";

const API_BASE = (process.env.WORKSPACE_API_URL || "http://localhost:3000").replace(
  /\/+$/,
  ""
);
const WORKER_TOKEN =
  process.env.WORKER_AUTH_TOKEN || "dev-worker-auth-token-change-in-production";
const WORKER_ID =
  process.env.WORKER_ID || `worker_cloud_${os.hostname()}_${process.pid}`;
const WORKER_NAME = process.env.WORKER_NAME || `Cloud Worker (${os.hostname()})`;
const WORKER_TYPE = (process.env.WORKER_TYPE as "cloud" | "local-mac") || "cloud";

async function apiFetch(path: string, init?: RequestInit) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${WORKER_TOKEN}`,
      ...(init?.body && typeof init.body === "string"
        ? { "Content-Type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`API ${path} failed (${res.status}): ${text}`);
  }
  return res;
}

async function downloadInputArtifact(
  taskId: string,
  artifactId: string
): Promise<InputArtifactData> {
  const res = await apiFetch(`/api/workers/jobs/${taskId}/input/${artifactId}`);
  const filename = res.headers.get("x-artifact-filename") || `${artifactId}.bin`;
  const mimeType = res.headers.get("content-type") || "application/octet-stream";
  const bytes = Buffer.from(await res.arrayBuffer());
  return { id: artifactId, filename, mimeType, bytes };
}

async function executeTask(task: {
  id: string;
  type: string;
  environment: string;
  payload: Record<string, unknown>;
}) {
  const sandbox = await createTaskSandbox(task.id);
  const logQueue: Array<{ stream: "stdout" | "stderr" | "system"; message: string }> =
    [];

  const flushLogs = async () => {
    if (logQueue.length === 0) return;
    const batch = logQueue.splice(0, logQueue.length);
    await apiFetch(`/api/workers/jobs/${task.id}/logs`, {
      method: "POST",
      body: JSON.stringify({ entries: batch }),
    }).catch(() => {});
  };

  const onLog = (stream: "stdout" | "stderr" | "system", message: string) => {
    logQueue.push({ stream, message });
    if (logQueue.length >= 10) {
      void flushLogs();
    }
  };

  const isCancelled = async () => {
    try {
      const res = await apiFetch(`/api/workers/jobs/${task.id}/progress`, {
        method: "POST",
        body: JSON.stringify({ stage: "running", progress: 50 }),
      });
      const json = (await res.json()) as { cancelRequested?: boolean };
      return Boolean(json.cancelRequested);
    } catch {
      return false;
    }
  };

  try {
    const inputIds = new Set<string>();
    if (Array.isArray(task.payload.inputFileIds)) {
      task.payload.inputFileIds.forEach((id) => inputIds.add(String(id)));
    }
    if (task.payload.fileId) inputIds.add(String(task.payload.fileId));
    if (Array.isArray(task.payload.additionalFileIds)) {
      task.payload.additionalFileIds.forEach((id) => inputIds.add(String(id)));
    }
    if (Array.isArray(task.payload.scenes)) {
      for (const s of task.payload.scenes as Array<{ artifactId?: string }>) {
        if (s.artifactId) inputIds.add(s.artifactId);
      }
    }
    if (task.payload.audioArtifactId) {
      inputIds.add(String(task.payload.audioArtifactId));
    }
    if (task.payload.backgroundArtifactId) {
      inputIds.add(String(task.payload.backgroundArtifactId));
    }
    if (Array.isArray(task.payload.layers)) {
      for (const l of task.payload.layers as Array<{ artifactId?: string }>) {
        if (l.artifactId) inputIds.add(l.artifactId);
      }
    }

    const inputs: InputArtifactData[] = [];
    for (const artId of inputIds) {
      const loaded = await downloadInputArtifact(task.id, artId);
      inputs.push(loaded);
      await writeSandboxFile(sandbox, loaded.filename, loaded.bytes, true);
    }

    let result: HandlerResult;
    if (task.type === "execute_code") {
      result = await handleExecuteCode({
        sandbox,
        payload: task.payload,
        onLog,
        isCancelled,
      });
    } else if (task.type === "run_command") {
      result = await handleRunCommand({
        sandbox,
        payload: task.payload,
        onLog,
        isCancelled,
      });
    } else if (task.type === "process_file") {
      result = await handleProcessFile({
        sandbox,
        payload: task.payload,
        inputs,
        onLog,
        isCancelled,
      });
    } else if (task.type === "render_html") {
      result = await handleRenderHtml({
        payload: task.payload,
        onLog,
      });
    } else if (task.type === "render_video") {
      result = await handleRenderVideo({
        sandbox,
        payload: task.payload,
        inputs,
        onLog,
        isCancelled,
      });
    } else if (task.type === "edit_video") {
      result = await handleEditVideo({
        sandbox,
        payload: task.payload,
        inputs,
        onLog,
        isCancelled,
      });
    } else if (task.type === "composite_image") {
      result = await handleCompositeImage({
        payload: task.payload,
        inputs,
        onLog,
      });
    } else {
      result = {
        status: "failed",
        exitCode: 1,
        durationMs: 0,
        errorMessage: `Unknown task type: ${task.type}`,
        artifacts: [],
      };
    }

    await flushLogs();

    const INLINE_LIMIT = 1_500_000;
    const CHUNK_SIZE = 500_000;
    const inlineArtifacts = [];
    const preUploadedArtifactIds: string[] = [];

    for (const a of result.artifacts) {
      if (a.data.length <= INLINE_LIMIT) {
        inlineArtifacts.push({
          filename: a.filename,
          contentBase64: a.data.toString("base64"),
          metadata: a.metadata,
        });
      } else {
        const artifactId = `art_${crypto.randomUUID()}`;
        const totalChunks = Math.ceil(a.data.length / CHUNK_SIZE);
        for (let i = 0; i < totalChunks; i++) {
          const slice = a.data.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
          await apiFetch(`/api/workers/jobs/${task.id}/artifact-chunk`, {
            method: "POST",
            body: JSON.stringify({
              artifactId,
              chunkIndex: i,
              dataBase64: slice.toString("base64"),
            }),
          });
        }
        await apiFetch(`/api/workers/jobs/${task.id}/artifact-finalize`, {
          method: "POST",
          body: JSON.stringify({
            artifactId,
            filename: a.filename,
            totalChunks,
            sizeBytes: a.data.length,
            metadata: a.metadata,
          }),
        });
        preUploadedArtifactIds.push(artifactId);
      }
    }

    await apiFetch(`/api/workers/jobs/${task.id}/complete`, {
      method: "POST",
      body: JSON.stringify({
        workerId: WORKER_ID,
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        errorMessage: result.errorMessage ?? null,
        result: result.result ?? {},
        artifacts: inlineArtifacts,
        preUploadedArtifactIds,
      }),
    });
  } catch (err) {
    await flushLogs();
    await apiFetch(`/api/workers/jobs/${task.id}/complete`, {
      method: "POST",
      body: JSON.stringify({
        workerId: WORKER_ID,
        status: "failed",
        exitCode: 1,
        errorMessage: err instanceof Error ? err.message : String(err),
      }),
    }).catch(() => {});
  } finally {
    await cleanupTaskSandbox(sandbox);
  }
}

async function main() {
  console.log(`[worker] Starting ${WORKER_ID} (${WORKER_TYPE}) -> ${API_BASE}`);
  const capabilities = await probeWorkerCapabilities();

  let registered = false;
  while (!registered) {
    try {
      await apiFetch("/api/workers/register", {
        method: "POST",
        body: JSON.stringify({
          id: WORKER_ID,
          name: WORKER_NAME,
          workerType: WORKER_TYPE,
          hostname: os.hostname(),
          platform: `${process.platform}-${process.arch}`,
          capabilities,
        }),
      });
      registered = true;
      console.log(`[worker] Registered successfully`);
    } catch (err) {
      console.warn(
        `[worker] Waiting for backend API (${err instanceof Error ? err.message : err})...`
      );
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  let running = true;
  process.on("SIGINT", () => {
    running = false;
  });
  process.on("SIGTERM", () => {
    running = false;
  });

  let lastHeartbeat = Date.now();
  while (running) {
    try {
      const res = await apiFetch("/api/workers/poll", {
        method: "POST",
        body: JSON.stringify({
          workerId: WORKER_ID,
          workerType: WORKER_TYPE,
        }),
      });
      const json = (await res.json()) as {
        task: {
          id: string;
          type: string;
          environment: string;
          payload: Record<string, unknown>;
        } | null;
      };

      if (json.task) {
        console.log(`[worker] Executing task ${json.task.id} (${json.task.type})`);
        await executeTask(json.task);
        console.log(`[worker] Finished task ${json.task.id}`);
        lastHeartbeat = Date.now();
        continue;
      }

      if (Date.now() - lastHeartbeat > 30_000) {
        await apiFetch("/api/workers/heartbeat", {
          method: "POST",
          body: JSON.stringify({
            id: WORKER_ID,
            status: "online",
            currentTaskId: null,
          }),
        }).catch(() => {});
        lastHeartbeat = Date.now();
      }
    } catch (err) {
      console.error(
        `[worker] Poll error: ${err instanceof Error ? err.message : err}`
      );
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

main().catch((err) => {
  console.error("[worker] Fatal error:", err);
  process.exit(1);
});
