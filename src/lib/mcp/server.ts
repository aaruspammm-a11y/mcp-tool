import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  createArtifactFromBytes,
  deleteArtifact,
  getArtifactWithDownloadUrl,
  inspectArtifact,
  listArtifacts,
  readArtifactContent,
  verifyArtifact,
} from "@/lib/services/artifacts";
import {
  cancelTask,
  createTask,
  getTaskById,
  getTaskLogs,
  waitForTaskCompletion,
} from "@/lib/services/tasks";
import {
  getWorkspaceCapabilities,
  getWorkspaceStatus,
  listTools,
} from "@/lib/services/workers";
import { tryInlineExecution } from "@/lib/services/inlineExecutor";
import {
  createDriveFolder,
  downloadDriveFile,
  ensureRootFolder,
  getGoogleDriveConfig,
  listDriveFiles,
  uploadDriveFile,
} from "@/lib/services/googleDrive";
import { getSignedUploadUrl } from "@/lib/storage";

type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function jsonResult(data: unknown, isError = false, extraBlocks: McpContentBlock[] = []) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
      ...extraBlocks,
    ],
    isError,
  };
}

async function enrichArtifactsWithLinks(
  workspaceId: string,
  artifacts: Array<{ id: string; filename: string; mimeType: string; sizeBytes: number }>
) {
  const extraBlocks: McpContentBlock[] = [];
  const enriched = await Promise.all(
    artifacts.map(async (a) => {
      const withUrl = await getArtifactWithDownloadUrl(a.id, workspaceId);
      if (
        a.mimeType === "image/png" ||
        a.mimeType === "image/jpeg" ||
        a.mimeType === "image/webp"
      ) {
        const loaded = await readArtifactContent(a.id, workspaceId);
        if (loaded && loaded.bytes.length <= 2 * 1024 * 1024) {
          extraBlocks.push({
            type: "image",
            data: loaded.bytes.toString("base64"),
            mimeType: a.mimeType,
          });
        }
      }
      return {
        artifactId: a.id,
        filename: a.filename,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        downloadUrl: withUrl?.downloadUrl ?? null,
        previewUrl: withUrl?.previewUrl ?? null,
        markdownLink: withUrl?.downloadUrl
          ? `[Download ${a.filename}](${withUrl.downloadUrl})`
          : null,
      };
    })
  );
  return { enriched, extraBlocks };
}

export function createWorkspaceMcpServer(context: {
  userId: string;
  workspaceId: string;
}): McpServer {
  const server = new McpServer({
    name: "chatgpt-execution-workspace",
    version: "1.0.0",
  });

  const { userId, workspaceId } = context;

  // 1. workspace_status
  server.tool(
    "workspace_status",
    "Check whether the execution workspace is available and functioning, including active workers, queue status, storage availability, enabled tool categories, and resource limits.",
    {},
    async () => {
      const status = await getWorkspaceStatus(workspaceId);
      return jsonResult(status);
    }
  );

  // 2. workspace_capabilities
  server.tool(
    "workspace_capabilities",
    "Discover what runtimes, libraries, and media/file processing capabilities are currently installed and working on active execution workers.",
    {},
    async () => {
      const capabilities = await getWorkspaceCapabilities();
      const registry = await listTools();
      return jsonResult({
        ...capabilities,
        registeredTools: registry.map((t) => ({
          name: t.name,
          category: t.category,
          enabled: t.enabled,
          environment: t.environment,
        })),
      });
    }
  );

  // 3. workspace_create_file
  server.tool(
    "workspace_create_file",
    "Create a file inside the execution workspace from text or base64 content. Returns the file ID, metadata, and a signed download URL.",
    {
      filename: z.string().min(1).describe("Target filename (e.g. 'chart.svg', 'script.py')"),
      content: z.string().describe("File content (UTF-8 text or base64 if encoding='base64')"),
      encoding: z.enum(["utf8", "base64"]).default("utf8").describe("Content encoding"),
      fileType: z.string().optional().describe("Optional MIME type or extension hint"),
      folder: z.string().optional().describe("Optional relative folder inside workspace"),
    },
    async ({ filename, content, encoding, fileType, folder }) => {
      try {
        const bytes =
          encoding === "base64"
            ? Buffer.from(content, "base64")
            : Buffer.from(content, "utf8");
        const artifact = await createArtifactFromBytes({
          workspaceId,
          userId,
          filename,
          folder,
          mimeType: fileType,
          data: bytes,
          actor: "mcp",
        });
        const withUrl = await getArtifactWithDownloadUrl(artifact.id, workspaceId);
        return jsonResult({
          fileId: artifact.id,
          filename: artifact.filename,
          sizeBytes: artifact.sizeBytes,
          contentType: artifact.mimeType,
          storageReference: artifact.storageKey,
          downloadUrl: withUrl?.downloadUrl ?? null,
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 4. workspace_upload_file
  server.tool(
    "workspace_upload_file",
    "Prepare a file upload into the workspace (returns a signed upload URL) or import a file from a supported HTTPS URL.",
    {
      filename: z.string().min(1).describe("Target filename"),
      folder: z.string().optional().describe("Optional destination folder"),
      sourceUrl: z
        .string()
        .url()
        .optional()
        .describe("Optional HTTPS URL to fetch and store directly"),
      processingInstructions: z
        .string()
        .optional()
        .describe("Optional note on intended processing"),
    },
    async ({ filename, folder, sourceUrl, processingInstructions }) => {
      try {
        if (sourceUrl) {
          const parsedUrl = new URL(sourceUrl);
          if (parsedUrl.protocol !== "https:") {
            return jsonResult(
              { error: "Only HTTPS sourceUrl imports are permitted" },
              true
            );
          }
          const resp = await fetch(sourceUrl);
          if (!resp.ok) {
            return jsonResult(
              { error: `Failed to fetch sourceUrl: HTTP ${resp.status}` },
              true
            );
          }
          const bytes = Buffer.from(await resp.arrayBuffer());
          const artifact = await createArtifactFromBytes({
            workspaceId,
            userId,
            filename,
            folder,
            mimeType: resp.headers.get("content-type") || undefined,
            data: bytes,
            metadata: processingInstructions
              ? { processingInstructions, sourceUrl }
              : { sourceUrl },
            actor: "mcp",
          });
          return jsonResult({
            status: "uploaded",
            fileId: artifact.id,
            filename: artifact.filename,
            sizeBytes: artifact.sizeBytes,
            mimeType: artifact.mimeType,
          });
        }

        const uploadId = `upl_${crypto.randomUUID()}`;
        const signed = getSignedUploadUrl(uploadId, 900);
        return jsonResult({
          status: "upload_url_ready",
          uploadId,
          uploadUrl: `${signed.url}&filename=${encodeURIComponent(filename)}${
            folder ? `&folder=${encodeURIComponent(folder)}` : ""
          }`,
          method: "PUT",
          expiresAt: signed.expiresAt,
          instructions:
            "Send binary file bytes via HTTP PUT to uploadUrl. The response will contain the created artifact ID.",
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 5. workspace_execute_code
  server.tool(
    "workspace_execute_code",
    "Execute Python, JavaScript, TypeScript, or controlled Bash code inside an isolated sandbox worker. Waits briefly for fast scripts or returns a job ID for asynchronous polling.",
    {
      language: z.enum(["python", "javascript", "typescript", "bash"]),
      code: z.string().min(1).describe("Source code to execute"),
      dependencies: z
        .array(z.string())
        .optional()
        .describe("Optional packages (approved/installed in sandbox)"),
      inputFileIds: z
        .array(z.string())
        .optional()
        .describe("Workspace artifact IDs to mount into the sandbox working directory"),
      timeoutMs: z
        .number()
        .int()
        .min(1000)
        .max(300000)
        .default(30000)
        .describe("Execution timeout in milliseconds"),
      description: z.string().optional().describe("Short task description"),
      waitMs: z
        .number()
        .int()
        .min(0)
        .max(15000)
        .default(8000)
        .describe("How long to wait synchronously before returning async job reference"),
    },
    async ({
      language,
      code,
      dependencies,
      inputFileIds,
      timeoutMs,
      description,
      waitMs,
    }) => {
      const env =
        language === "python"
          ? "python"
          : language === "bash"
          ? "bash"
          : "node";

      const task = await createTask({
        workspaceId,
        userId,
        type: "execute_code",
        environment: env,
        description: description ?? `Execute ${language} script`,
        payload: {
          language,
          code,
          dependencies: dependencies ?? [],
          inputFileIds: inputFileIds ?? [],
          timeoutMs,
        },
        actor: "mcp",
      });

      const latest =
        waitMs > 0
          ? await waitForTaskCompletion(task.id, workspaceId, waitMs)
          : task;
      const logs = await getTaskLogs(task.id, { limit: 100 });
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });

      return jsonResult({
        jobId: latest.id,
        status: latest.status,
        stage: latest.stage,
        exitCode: latest.exitCode,
        durationMs: latest.durationMs,
        errorMessage: latest.errorMessage,
        stdout: logs.logs
          .filter((l) => l.stream === "stdout")
          .map((l) => l.message)
          .join("\n"),
        stderr: logs.logs
          .filter((l) => l.stream === "stderr")
          .map((l) => l.message)
          .join("\n"),
        generatedFiles: artifacts.map((a) => ({
          artifactId: a.id,
          filename: a.filename,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
        })),
      });
    }
  );

  // 6. workspace_run_command
  server.tool(
    "workspace_run_command",
    "Run an approved registered utility command (ffmpeg, ffprobe, svgo, python3, node) with validated arguments and input files.",
    {
      command: z.enum(["ffmpeg", "ffprobe", "svgo", "python3", "node"]),
      args: z.array(z.string()).describe("Validated argument array (no shell interpolation)"),
      inputFileIds: z.array(z.string()).optional(),
      outputFilename: z.string().optional(),
      timeoutMs: z.number().int().min(1000).max(300000).default(60000),
      waitMs: z.number().int().min(0).max(15000).default(8000),
    },
    async ({ command, args, inputFileIds, outputFilename, timeoutMs, waitMs }) => {
      const env =
        command === "ffmpeg" || command === "ffprobe"
          ? "media"
          : command === "svgo"
          ? "svg"
          : command === "python3"
          ? "python"
          : "node";

      const task = await createTask({
        workspaceId,
        userId,
        type: "run_command",
        environment: env,
        description: `Run command: ${command}`,
        payload: {
          command,
          args,
          inputFileIds: inputFileIds ?? [],
          outputFilename,
          timeoutMs,
        },
        actor: "mcp",
      });

      const latest =
        waitMs > 0
          ? await waitForTaskCompletion(task.id, workspaceId, waitMs)
          : task;
      const logs = await getTaskLogs(task.id, { limit: 100 });
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });

      return jsonResult({
        jobId: latest.id,
        status: latest.status,
        exitCode: latest.exitCode,
        durationMs: latest.durationMs,
        errorMessage: latest.errorMessage,
        logs: logs.logs,
        generatedFiles: artifacts.map((a) => ({
          artifactId: a.id,
          filename: a.filename,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
        })),
      });
    }
  );

  // 7. workspace_process_file
  server.tool(
    "workspace_process_file",
    "Process workspace files using installed utilities: resize/compress/convert images, rasterize SVG to PNG, wrap/trace PNG to SVG, generate/merge/split PDFs, extract audio/frames from video, or create ZIP archives. For generate_pdf, fileId is optional if parameters.text or parameters.content is provided.",
    {
      fileId: z.string().optional().describe("Primary input artifact ID (optional for generate_pdf)"),
      additionalFileIds: z
        .array(z.string())
        .optional()
        .describe("Additional artifact IDs (e.g. for merge_pdfs or create_zip)"),
      operation: z.enum([
        "resize_image",
        "compress_image",
        "convert_image",
        "svg_to_png",
        "png_to_svg",
        "optimize_svg",
        "generate_pdf",
        "merge_pdfs",
        "split_pdf",
        "extract_audio",
        "extract_frames",
        "extract_contact_sheet",
        "create_zip",
        "transcode_media",
      ]),
      parameters: z.record(z.unknown()).optional(),
      outputFormat: z.string().optional(),
      outputFilename: z.string().optional(),
      waitMs: z.number().int().min(0).max(15000).default(8000),
    },
    async ({
      fileId,
      additionalFileIds,
      operation,
      parameters,
      outputFormat,
      outputFilename,
      waitMs,
    }) => {
      const env = operation.includes("pdf")
        ? "pdf"
        : operation.includes("svg")
        ? "svg"
        : operation.includes("audio") ||
          operation.includes("frames") ||
          operation.includes("media") ||
          operation.includes("image")
        ? "media"
        : "node";

      const task = await createTask({
        workspaceId,
        userId,
        type: "process_file",
        environment: env,
        description: `Process file (${operation})`,
        payload: {
          fileId,
          additionalFileIds: additionalFileIds ?? [],
          operation,
          parameters: parameters ?? {},
          outputFormat,
          outputFilename,
        },
        actor: "mcp",
      });

      let latest = await waitForTaskCompletion(task.id, workspaceId, Math.min(waitMs, 1500));
      if (latest.status === "queued") {
        const ranInline = await tryInlineExecution(task.id, workspaceId);
        if (ranInline) {
          latest = await waitForTaskCompletion(task.id, workspaceId, 500);
        } else if (waitMs > 1500) {
          latest = await waitForTaskCompletion(task.id, workspaceId, waitMs - 1500);
        }
      } else if (latest.status === "running" && waitMs > 1500) {
        latest = await waitForTaskCompletion(task.id, workspaceId, waitMs - 1500);
      }
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });
      const { enriched, extraBlocks } = await enrichArtifactsWithLinks(
        workspaceId,
        artifacts
      );

      return jsonResult(
        {
          jobId: latest.id,
          status: latest.status,
          errorMessage: latest.errorMessage,
          result: latest.result,
          generatedArtifacts: enriched,
        },
        false,
        extraBlocks
      );
    }
  );

  // 8. workspace_render_html
  server.tool(
    "workspace_render_html",
    "Bundle and render an HTML/CSS/JavaScript project (including SVG or animations) and export HTML, PNG, PDF, or MP4/WebM motion-graphics video (use window.__setTime(tSeconds) for deterministic frame animation).",
    {
      html: z.string().min(1),
      css: z.string().optional(),
      js: z.string().optional(),
      title: z.string().optional(),
      width: z.number().int().min(100).max(3840).default(1280),
      height: z.number().int().min(100).max(2160).default(720),
      exportFormat: z.enum(["html", "png", "pdf", "mp4", "webm"]).default("html"),
      fps: z.number().int().min(1).max(60).default(24),
      durationSeconds: z.number().positive().max(15).default(3),
      outputFilename: z.string().optional(),
      waitMs: z.number().int().min(0).max(15000).default(10000),
    },
    async ({
      html,
      css,
      js,
      title,
      width,
      height,
      exportFormat,
      fps,
      durationSeconds,
      outputFilename,
      waitMs,
    }) => {
      const task = await createTask({
        workspaceId,
        userId,
        type: "render_html",
        environment: "browser",
        description: `Render HTML project (${exportFormat})`,
        payload: {
          html,
          css: css ?? "",
          js: js ?? "",
          title: title ?? "Rendered Project",
          width,
          height,
          exportFormat,
          fps,
          durationSeconds,
          outputFilename,
        },
        actor: "mcp",
      });

      let latest = await waitForTaskCompletion(task.id, workspaceId, Math.min(waitMs, 1500));
      if (latest.status === "queued") {
        const ranInline = await tryInlineExecution(task.id, workspaceId);
        if (ranInline) {
          latest = await waitForTaskCompletion(task.id, workspaceId, 500);
        } else if (waitMs > 1500) {
          latest = await waitForTaskCompletion(task.id, workspaceId, waitMs - 1500);
        }
      } else if (latest.status === "running" && waitMs > 1500) {
        latest = await waitForTaskCompletion(task.id, workspaceId, waitMs - 1500);
      }
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });
      const { enriched, extraBlocks } = await enrichArtifactsWithLinks(
        workspaceId,
        artifacts
      );

      return jsonResult(
        {
          jobId: latest.id,
          status: latest.status,
          errorMessage: latest.errorMessage,
          result: latest.result,
          generatedArtifacts: enriched,
        },
        false,
        extraBlocks
      );
    }
  );

  // 9. workspace_render_video
  server.tool(
    "workspace_render_video",
    "Render a real video using FFmpeg from supplied image/video/audio artifact IDs, color/text slides, timing, transitions, output dimensions, and FPS.",
    {
      width: z.number().int().min(128).max(3840).default(1280),
      height: z.number().int().min(128).max(2160).default(720),
      fps: z.number().int().min(1).max(60).default(30),
      exportFormat: z.enum(["mp4", "webm", "gif"]).default("mp4"),
      outputFilename: z.string().default("output.mp4"),
      scenes: z
        .array(
          z.object({
            type: z.enum(["image", "video", "color"]).default("color"),
            artifactId: z.string().optional(),
            color: z.string().optional().default("#111827"),
            durationSeconds: z.number().positive().max(120).default(3),
            textOverlay: z.string().optional(),
          })
        )
        .min(1),
      audioArtifactId: z.string().optional(),
      waitMs: z.number().int().min(0).max(15000).default(8000),
    },
    async ({
      width,
      height,
      fps,
      exportFormat,
      outputFilename,
      scenes,
      audioArtifactId,
      waitMs,
    }) => {
      const task = await createTask({
        workspaceId,
        userId,
        type: "render_video",
        environment: "media",
        description: `Render ${exportFormat} video (${scenes.length} scene(s))`,
        payload: {
          width,
          height,
          fps,
          exportFormat,
          outputFilename,
          scenes,
          audioArtifactId,
        },
        actor: "mcp",
      });

      const latest =
        waitMs > 0
          ? await waitForTaskCompletion(task.id, workspaceId, waitMs)
          : task;
      const logs = await getTaskLogs(task.id, { limit: 50 });
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });

      const videoArt = artifacts.find((a) => a.mimeType.startsWith("video/"));

      return jsonResult({
        renderJobId: latest.id,
        status: latest.status,
        progress: latest.progress,
        stage: latest.stage,
        errorMessage: latest.errorMessage,
        renderingLogs: logs.logs.slice(-20),
        renderedVideo: videoArt
          ? {
              artifactId: videoArt.id,
              filename: videoArt.filename,
              mimeType: videoArt.mimeType,
              sizeBytes: videoArt.sizeBytes,
            }
          : null,
        generatedArtifacts: artifacts.map((a) => ({
          artifactId: a.id,
          filename: a.filename,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
        })),
      });
    }
  );

  // 10. workspace_task_status
  server.tool(
    "workspace_task_status",
    "Check the status, progress, stage, latest logs, and generated artifact references of an asynchronous task.",
    {
      jobId: z.string().min(1),
    },
    async ({ jobId }) => {
      const task = await getTaskById(jobId, workspaceId);
      if (!task) {
        return jsonResult({ error: `Task ${jobId} not found` }, true);
      }
      const logs = await getTaskLogs(jobId, { limit: 30 });
      const artifacts = await listArtifacts({ workspaceId, taskId: jobId });
      return jsonResult({
        jobId: task.id,
        status: task.status,
        stage: task.stage,
        progress: task.progress,
        exitCode: task.exitCode,
        durationMs: task.durationMs,
        errorMessage: task.errorMessage,
        latestLogs: logs.logs,
        artifacts: artifacts.map((a) => ({
          artifactId: a.id,
          filename: a.filename,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
        })),
      });
    }
  );

  // 11. workspace_get_logs
  server.tool(
    "workspace_get_logs",
    "Retrieve stdout, stderr, and system logs for a task with pagination.",
    {
      jobId: z.string().min(1),
      stream: z.enum(["stdout", "stderr", "system"]).optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(500).default(200),
    },
    async ({ jobId, stream, offset, limit }) => {
      const task = await getTaskById(jobId, workspaceId);
      if (!task) {
        return jsonResult({ error: `Task ${jobId} not found` }, true);
      }
      const result = await getTaskLogs(jobId, { stream, offset, limit });
      return jsonResult({
        jobId,
        status: task.status,
        ...result,
      });
    }
  );

  // 12. workspace_list_artifacts
  server.tool(
    "workspace_list_artifacts",
    "List generated or uploaded artifacts in the workspace, optionally filtered by taskId.",
    {
      taskId: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    },
    async ({ taskId, limit }) => {
      const artifacts = await listArtifacts({ workspaceId, taskId, limit });
      const enriched = await Promise.all(
        artifacts.map(async (a) => {
          const withUrl = await getArtifactWithDownloadUrl(a.id, workspaceId);
          return {
            artifactId: a.id,
            filename: a.filename,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            taskId: a.taskId,
            verificationStatus: a.verificationStatus,
            createdAt: a.createdAt,
            downloadUrl: withUrl?.downloadUrl ?? null,
            previewUrl: withUrl?.previewUrl ?? null,
          };
        })
      );
      return jsonResult({ artifacts: enriched });
    }
  );

  // 13. workspace_get_artifact
  server.tool(
    "workspace_get_artifact",
    "Retrieve artifact metadata, signed download URL, preview URL, and optionally inline text or base64 content.",
    {
      artifactId: z.string().min(1),
      includeContent: z
        .boolean()
        .default(false)
        .describe("If true, includes text content (for text/SVG/code) or base64 (for small binaries <= 512KB)"),
    },
    async ({ artifactId, includeContent }) => {
      const res = await getArtifactWithDownloadUrl(artifactId, workspaceId);
      if (!res) {
        return jsonResult({ error: `Artifact ${artifactId} not found` }, true);
      }

      let content: string | undefined;
      let contentEncoding: "utf8" | "base64" | undefined;
      if (includeContent) {
        const loaded = await readArtifactContent(artifactId, workspaceId);
        if (loaded) {
          const isText =
            loaded.artifact.mimeType.startsWith("text/") ||
            loaded.artifact.mimeType.includes("svg") ||
            loaded.artifact.mimeType.includes("json") ||
            loaded.artifact.mimeType.includes("javascript");
          if (isText && loaded.bytes.length <= 512 * 1024) {
            content = loaded.bytes.toString("utf8");
            contentEncoding = "utf8";
          } else if (loaded.bytes.length <= 512 * 1024) {
            content = loaded.bytes.toString("base64");
            contentEncoding = "base64";
          }
        }
      }

      return jsonResult({
        artifact: res.artifact,
        downloadUrl: res.downloadUrl,
        previewUrl: res.previewUrl,
        expiresAt: res.expiresAt,
        ...(content !== undefined ? { content, contentEncoding } : {}),
      });
    }
  );

  // 14. workspace_inspect_artifact
  server.tool(
    "workspace_inspect_artifact",
    "Inspect a generated artifact to extract real metadata: image dimensions/format/alpha, video duration/resolution/FPS/codecs, PDF page count/dimensions, SVG XML validity/viewBox/element count, or code/text preview.",
    {
      artifactId: z.string().min(1),
    },
    async ({ artifactId }) => {
      const inspection = await inspectArtifact(artifactId, workspaceId);
      if (!inspection) {
        return jsonResult({ error: `Artifact ${artifactId} not found` }, true);
      }
      return jsonResult({ inspection });
    }
  );

  // 15. workspace_verify_output
  server.tool(
    "workspace_verify_output",
    "Perform objective structured verification on a generated artifact (file non-empty, PDF/SVG validity, expected format, dimensions, duration, or page count).",
    {
      artifactId: z.string().min(1),
      expectedFormat: z.string().optional(),
      expectedWidth: z.number().int().positive().optional(),
      expectedHeight: z.number().int().positive().optional(),
      minDurationSeconds: z.number().nonnegative().optional(),
      maxDurationSeconds: z.number().positive().optional(),
      minPageCount: z.number().int().positive().optional(),
      requireNonEmpty: z.boolean().default(true),
    },
    async (params) => {
      const result = await verifyArtifact({
        ...params,
        workspaceId,
      });
      if (!result) {
        return jsonResult(
          { error: `Artifact ${params.artifactId} not found` },
          true
        );
      }
      return jsonResult(result, !result.verified);
    }
  );

  // 16. workspace_cancel_task
  server.tool(
    "workspace_cancel_task",
    "Cancel a queued or running task.",
    {
      jobId: z.string().min(1),
    },
    async ({ jobId }) => {
      const result = await cancelTask(jobId, workspaceId, userId, "mcp");
      if (!result.task) {
        return jsonResult({ error: `Task ${jobId} not found` }, true);
      }
      return jsonResult({
        jobId,
        cancelled: result.cancelled,
        status: result.task.status,
        reason: result.reason,
      });
    }
  );

  // 17. workspace_delete_artifact
  server.tool(
    "workspace_delete_artifact",
    "Delete a workspace artifact. Requires confirm=true.",
    {
      artifactId: z.string().min(1),
      confirm: z
        .boolean()
        .describe("Must be true to confirm permanent artifact deletion"),
    },
    async ({ artifactId, confirm }) => {
      if (!confirm) {
        return jsonResult(
          { error: "Deletion requires confirm=true" },
          true
        );
      }
      const deleted = await deleteArtifact(artifactId, workspaceId, userId, "mcp");
      if (!deleted) {
        return jsonResult({ error: `Artifact ${artifactId} not found` }, true);
      }
      return jsonResult({ deleted: true, artifactId });
    }
  );

  // 18. workspace_edit_video
  server.tool(
    "workspace_edit_video",
    "Edit an existing video with FFmpeg: trim, speed ramp, scale, color grade (cinematic/warm/cool/bw/vibrant presets + brightness/contrast/saturation/gamma/vignette), and mix audio.",
    {
      fileId: z.string().min(1).describe("Input video artifact ID"),
      startTime: z.number().nonnegative().optional(),
      endTime: z.number().positive().optional(),
      speedFactor: z.number().positive().max(4).optional(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      colorGrade: z
        .object({
          preset: z.enum(["cinematic", "warm", "cool", "bw", "vibrant"]).optional(),
          brightness: z.number().min(-1).max(1).optional(),
          contrast: z.number().min(0).max(2).optional(),
          saturation: z.number().min(0).max(3).optional(),
          gamma: z.number().min(0.1).max(10).optional(),
          vignette: z.boolean().optional(),
        })
        .optional(),
      audioArtifactId: z.string().optional(),
      exportFormat: z.enum(["mp4", "webm", "gif"]).default("mp4"),
      outputFilename: z.string().default("edited_video.mp4"),
      waitMs: z.number().int().min(0).max(15000).default(12000),
    },
    async (args) => {
      const task = await createTask({
        workspaceId,
        userId,
        type: "edit_video",
        environment: "media",
        description: `Edit video ${args.fileId}`,
        payload: args,
        actor: "mcp",
      });
      const latest =
        args.waitMs > 0
          ? await waitForTaskCompletion(task.id, workspaceId, args.waitMs)
          : task;
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });
      const { enriched, extraBlocks } = await enrichArtifactsWithLinks(
        workspaceId,
        artifacts
      );
      return jsonResult(
        {
          jobId: latest.id,
          status: latest.status,
          errorMessage: latest.errorMessage,
          generatedArtifacts: enriched,
        },
        false,
        extraBlocks
      );
    }
  );

  // 19. workspace_video_contact_sheet
  server.tool(
    "workspace_video_contact_sheet",
    "Extract evenly spaced frames from a video into a contact-sheet PNG grid and return it as an inline image so you can visually inspect video edits, transitions, and color grading.",
    {
      fileId: z.string().min(1),
      columns: z.number().int().min(2).max(5).default(3),
      rows: z.number().int().min(2).max(5).default(3),
      waitMs: z.number().int().min(0).max(15000).default(10000),
    },
    async ({ fileId, columns, rows, waitMs }) => {
      const task = await createTask({
        workspaceId,
        userId,
        type: "process_file",
        environment: "media",
        description: `Extract ${columns}x${rows} contact sheet`,
        payload: {
          fileId,
          operation: "extract_contact_sheet",
          parameters: { columns, rows },
        },
        actor: "mcp",
      });
      const latest = await waitForTaskCompletion(task.id, workspaceId, waitMs);
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });
      const { enriched, extraBlocks } = await enrichArtifactsWithLinks(
        workspaceId,
        artifacts
      );
      return jsonResult(
        {
          jobId: latest.id,
          status: latest.status,
          errorMessage: latest.errorMessage,
          contactSheet: enriched[0] ?? null,
        },
        false,
        extraBlocks
      );
    }
  );

  // 20. workspace_composite_image
  server.tool(
    "workspace_composite_image",
    "Composite multiple image layers deterministically with optional color-key background removal, resizing, brightness/saturation matching, positioning, and blend modes.",
    {
      backgroundArtifactId: z.string().optional(),
      width: z.number().int().min(64).max(4096).default(1280),
      height: z.number().int().min(64).max(4096).default(720),
      backgroundColor: z.string().default("#ffffff"),
      layers: z
        .array(
          z.object({
            artifactId: z.string().min(1),
            x: z.number().default(0),
            y: z.number().default(0),
            width: z.number().int().positive().optional(),
            height: z.number().int().positive().optional(),
            blend: z
              .enum([
                "over",
                "multiply",
                "screen",
                "overlay",
                "darken",
                "lighten",
                "soft-light",
              ])
              .default("over"),
            brightness: z.number().positive().optional(),
            saturation: z.number().nonnegative().optional(),
            removeBackgroundColor: z
              .object({
                r: z.number().int().min(0).max(255),
                g: z.number().int().min(0).max(255),
                b: z.number().int().min(0).max(255),
                tolerance: z.number().min(1).max(255).default(45),
              })
              .optional(),
          })
        )
        .min(1),
      exportFormat: z.enum(["png", "jpeg", "webp"]).default("png"),
      outputFilename: z.string().default("composite.png"),
      waitMs: z.number().int().min(0).max(15000).default(10000),
    },
    async (args) => {
      const task = await createTask({
        workspaceId,
        userId,
        type: "composite_image",
        environment: "media",
        description: `Composite ${args.layers.length} image layer(s)`,
        payload: args,
        actor: "mcp",
      });
      const latest = await waitForTaskCompletion(task.id, workspaceId, args.waitMs);
      const artifacts = await listArtifacts({ workspaceId, taskId: task.id });
      const { enriched, extraBlocks } = await enrichArtifactsWithLinks(
        workspaceId,
        artifacts
      );
      return jsonResult(
        {
          jobId: latest.id,
          status: latest.status,
          errorMessage: latest.errorMessage,
          generatedArtifacts: enriched,
        },
        false,
        extraBlocks
      );
    }
  );

  // 21. drive_status
  server.tool(
    "drive_status",
    "Check whether Google Drive is connected to this workspace and inspect the dedicated MCP root folder. Access is strictly restricted to that MCP folder and its subfolders.",
    {},
    async () => {
      const cfg = await getGoogleDriveConfig();
      let rootFolder = null;
      if (cfg?.refreshToken) {
        try {
          rootFolder = await ensureRootFolder();
        } catch {
          // ignore
        }
      }
      return jsonResult({
        configured: Boolean(cfg?.clientId && cfg?.clientSecret),
        connected: Boolean(cfg?.refreshToken),
        email: cfg?.email ?? null,
        rootFolderId: rootFolder?.id ?? cfg?.rootFolderId ?? null,
        rootFolderName: rootFolder?.name ?? cfg?.rootFolderName ?? "MCP",
        rootFolderUrl: rootFolder?.webViewLink ?? null,
        accessPolicy: "Strictly restricted to the dedicated MCP folder and its subfolders",
      });
    }
  );

  // 22. drive_list
  server.tool(
    "drive_list",
    "List or search files and folders STRICTLY inside the dedicated MCP Google Drive folder (or a subfolder inside it). Cannot access unrelated or shared files outside MCP.",
    {
      query: z.string().optional().describe("Optional filename substring search"),
      folderId: z.string().optional().describe("Optional subfolder ID inside MCP"),
      pageSize: z.number().int().min(1).max(100).default(25),
    },
    async ({ query, folderId, pageSize }) => {
      try {
        const result = await listDriveFiles({ query, folderId, pageSize });
        return jsonResult(result);
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 23. drive_create_folder
  server.tool(
    "drive_create_folder",
    "Create a new subfolder inside the dedicated MCP Google Drive folder (cannot create folders outside MCP).",
    {
      name: z.string().min(1),
      parentId: z.string().optional(),
    },
    async ({ name, parentId }) => {
      try {
        const folder = await createDriveFolder({ name, parentId });
        return jsonResult({ folder });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 24. drive_import_file
  server.tool(
    "drive_import_file",
    "Import a file from inside the dedicated MCP Google Drive folder into the execution workspace. Rejects any file outside MCP.",
    {
      driveFileId: z.string().min(1),
    },
    async ({ driveFileId }) => {
      try {
        const downloaded = await downloadDriveFile(driveFileId);
        const artifact = await createArtifactFromBytes({
          workspaceId,
          userId,
          filename: downloaded.filename,
          mimeType: downloaded.mimeType,
          data: downloaded.bytes,
          metadata: { source: "google_drive", driveFileId },
          actor: "mcp",
        });
        return jsonResult({
          artifactId: artifact.id,
          filename: artifact.filename,
          mimeType: artifact.mimeType,
          sizeBytes: artifact.sizeBytes,
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 25. drive_export_artifact
  server.tool(
    "drive_export_artifact",
    "Export a generated workspace artifact directly into the dedicated MCP Google Drive folder (or a subfolder inside MCP) and return the Drive link.",
    {
      artifactId: z.string().min(1),
      parentFolderId: z.string().optional(),
      filename: z.string().optional(),
    },
    async ({ artifactId, parentFolderId, filename }) => {
      try {
        const loaded = await readArtifactContent(artifactId, workspaceId);
        if (!loaded) {
          return jsonResult({ error: `Artifact ${artifactId} not found` }, true);
        }
        const uploaded = await uploadDriveFile({
          filename: filename || loaded.artifact.filename,
          mimeType: loaded.artifact.mimeType,
          bytes: loaded.bytes,
          parentId: parentFolderId,
        });
        return jsonResult({ uploaded });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  return server;
}
