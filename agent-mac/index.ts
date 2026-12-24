import os from "node:os";
import path from "node:path";
import { probeWorkerCapabilities } from "../worker/capabilities";
import {
  cleanupTaskSandbox,
  createTaskSandbox,
  writeSandboxFile,
} from "../worker/sandbox";
import { handleExecuteCode, HandlerResult } from "../worker/handlers/executeCode";
import { handleProcessFile, InputArtifactData } from "../worker/handlers/processFile";

const API_BASE = (process.env.WORKSPACE_API_URL || "http://localhost:3000").replace(
  /\/+$/,
  ""
);
const WORKER_TOKEN =
  process.env.WORKER_AUTH_TOKEN || "dev-worker-auth-token-change-in-production";
const AGENT_ID =
  process.env.MAC_AGENT_ID || `mac_agent_${os.hostname()}_${os.userInfo().username}`;

const ALLOWED_FOLDERS = (process.env.MAC_AGENT_ALLOWED_FOLDERS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((p) => path.resolve(p));

const ALLOWED_APPS = (process.env.MAC_AGENT_ALLOWED_APPS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

let paused = false;

async function apiFetch(apiPath: string, init?: RequestInit) {
  const res = await fetch(`${API_BASE}${apiPath}`, {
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
    throw new Error(`API ${apiPath} failed (${res.status}): ${await res.text()}`);
  }
  return res;
}

async function main() {
  console.log(`[mac-agent] Starting outbound Mac agent ${AGENT_ID} -> ${API_BASE}`);
  console.log(
    `[mac-agent] Allowed folders: ${
      ALLOWED_FOLDERS.length > 0 ? ALLOWED_FOLDERS.join(", ") : "(sandbox only)"
    }`
  );
  console.log(
    `[mac-agent] Allowed apps: ${
      ALLOWED_APPS.length > 0 ? ALLOWED_APPS.join(", ") : "(none)"
    }`
  );

  const capabilities = await probeWorkerCapabilities();

  await apiFetch("/api/workers/register", {
    method: "POST",
    body: JSON.stringify({
      id: AGENT_ID,
      name: `Local Mac Agent (${os.hostname()})`,
      workerType: "local-mac",
      hostname: os.hostname(),
      platform: `darwin-${process.arch}`,
      capabilities,
      allowedFolders: ALLOWED_FOLDERS,
      allowedApps: ALLOWED_APPS,
    }),
  });

  process.on("SIGUSR1", () => {
    paused = !paused;
    console.log(`[mac-agent] ${paused ? "Paused" : "Resumed"}`);
  });

  let running = true;
  process.on("SIGINT", () => {
    running = false;
  });

  while (running) {
    if (paused) {
      await apiFetch("/api/workers/heartbeat", {
        method: "POST",
        body: JSON.stringify({ id: AGENT_ID, status: "paused" }),
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }

    try {
      const res = await apiFetch("/api/workers/poll", {
        method: "POST",
        body: JSON.stringify({ workerId: AGENT_ID, workerType: "local-mac" }),
      });
      const { task } = (await res.json()) as {
        task: {
          id: string;
          type: string;
          payload: Record<string, unknown>;
        } | null;
      };

      if (task) {
        const sandbox = await createTaskSandbox(task.id);
        try {
          const inputs: InputArtifactData[] = [];
          if (task.payload.fileId) {
            const artRes = await apiFetch(
              `/api/workers/jobs/${task.id}/input/${String(task.payload.fileId)}`
            );
            const filename =
              artRes.headers.get("x-artifact-filename") || "input.bin";
            const bytes = Buffer.from(await artRes.arrayBuffer());
            inputs.push({
              id: String(task.payload.fileId),
              filename,
              mimeType: artRes.headers.get("content-type") || "application/octet-stream",
              bytes,
            });
            await writeSandboxFile(sandbox, filename, bytes, true);
          }

          let result: HandlerResult;
          const onLog = (stream: "stdout" | "stderr" | "system", message: string) => {
            void apiFetch(`/api/workers/jobs/${task.id}/logs`, {
              method: "POST",
              body: JSON.stringify({ entries: [{ stream, message }] }),
            }).catch(() => {});
          };

          if (task.type === "execute_code") {
            result = await handleExecuteCode({
              sandbox,
              payload: task.payload,
              onLog,
              isCancelled: async () => false,
            });
          } else if (task.type === "process_file") {
            result = await handleProcessFile({
              sandbox,
              payload: task.payload,
              inputs,
              onLog,
              isCancelled: async () => false,
            });
          } else {
            result = {
              status: "failed",
              exitCode: 1,
              durationMs: 0,
              errorMessage: `Local Mac agent does not support task type ${task.type}`,
              artifacts: [],
            };
          }

          await apiFetch(`/api/workers/jobs/${task.id}/complete`, {
            method: "POST",
            body: JSON.stringify({
              workerId: AGENT_ID,
              status: result.status,
              exitCode: result.exitCode,
              durationMs: result.durationMs,
              errorMessage: result.errorMessage ?? null,
              artifacts: result.artifacts.map((a) => ({
                filename: a.filename,
                contentBase64: a.data.toString("base64"),
                metadata: a.metadata,
              })),
            }),
          });
        } finally {
          await cleanupTaskSandbox(sandbox);
        }
      }
    } catch (err) {
      console.error(`[mac-agent] Error:`, err);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

main().catch((err) => {
  console.error("[mac-agent] Fatal:", err);
  process.exit(1);
});
