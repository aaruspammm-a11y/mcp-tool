import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { assertPathWithinRoot, scrubSandboxEnv } from "../src/lib/security";

export interface SandboxContext {
  taskId: string;
  dir: string;
  inputFilenames: Set<string>;
}

export async function createTaskSandbox(taskId: string): Promise<SandboxContext> {
  const baseDir = path.resolve(
    process.env.SANDBOX_BASE_DIR || "/tmp/mcp-workspace-sandbox"
  );
  const dir = path.join(baseDir, taskId);
  await fs.mkdir(dir, { recursive: true });
  return { taskId, dir, inputFilenames: new Set() };
}

export async function cleanupTaskSandbox(ctx: SandboxContext): Promise<void> {
  await fs.rm(ctx.dir, { recursive: true, force: true });
}

export async function writeSandboxFile(
  ctx: SandboxContext,
  filename: string,
  data: Buffer,
  isInput = false
): Promise<string> {
  const target = assertPathWithinRoot(ctx.dir, filename);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, data);
  if (isInput) {
    ctx.inputFilenames.add(path.relative(ctx.dir, target));
  }
  return target;
}

export async function collectOutputArtifacts(
  ctx: SandboxContext,
  ignoreNames: Set<string> = new Set()
): Promise<Array<{ filename: string; data: Buffer }>> {
  const results: Array<{ filename: string; data: Buffer }> = [];
  const entries = await fs.readdir(ctx.dir, { withFileTypes: true });
  const maxBytes = Number(process.env.MAX_ARTIFACT_SIZE_BYTES || 104857600);

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (ctx.inputFilenames.has(entry.name)) continue;
    if (ignoreNames.has(entry.name)) continue;

    const fullPath = assertPathWithinRoot(ctx.dir, entry.name);
    const stat = await fs.stat(fullPath);
    if (stat.size > maxBytes) continue;
    const data = await fs.readFile(fullPath);
    results.push({ filename: entry.name, data });
  }
  return results;
}

export async function runSandboxedProcess(params: {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  isCancelled?: () => Promise<boolean>;
}): Promise<{ exitCode: number; durationMs: number; timedOut: boolean; cancelled: boolean }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(params.cmd, params.args, {
      cwd: params.cwd,
      env: scrubSandboxEnv({
        HOME: params.cwd,
        TMPDIR: params.cwd,
        NODE_PATH: path.resolve(process.cwd(), "node_modules"),
      }),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let timedOut = false;
    let cancelled = false;
    let finished = false;

    const killChild = () => {
      if (!finished) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, params.timeoutMs);

    const cancelPoll = params.isCancelled
      ? setInterval(async () => {
          if (await params.isCancelled!()) {
            cancelled = true;
            killChild();
          }
        }, 1000)
      : null;

    child.stdout?.on("data", (d: Buffer) => {
      params.onStdout?.(d.toString("utf8"));
    });

    child.stderr?.on("data", (d: Buffer) => {
      params.onStderr?.(d.toString("utf8"));
    });

    child.on("error", (err) => {
      params.onStderr?.(`Process spawn error: ${err.message}\n`);
    });

    child.on("close", (code) => {
      finished = true;
      clearTimeout(timer);
      if (cancelPoll) clearInterval(cancelPoll);
      resolve({
        exitCode: code ?? (timedOut || cancelled ? 137 : 1),
        durationMs: Date.now() - start,
        timedOut,
        cancelled,
      });
    });
  });
}
