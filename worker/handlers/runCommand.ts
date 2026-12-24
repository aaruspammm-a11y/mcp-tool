import path from "node:path";
import { getFfmpegBinaryPath, getFfprobeBinaryPath } from "../capabilities";
import {
  collectOutputArtifacts,
  runSandboxedProcess,
  SandboxContext,
} from "../sandbox";
import type { HandlerResult } from "./executeCode";

export async function handleRunCommand(params: {
  sandbox: SandboxContext;
  payload: Record<string, unknown>;
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
  isCancelled: () => Promise<boolean>;
}): Promise<HandlerResult> {
  const command = String(params.payload.command || "");
  const args = Array.isArray(params.payload.args)
    ? params.payload.args.map(String)
    : [];
  const timeoutMs = Math.min(
    Number(process.env.MAX_EXECUTION_TIMEOUT_MS || 300000),
    Math.max(1000, Number(params.payload.timeoutMs || 60000))
  );

  // Prevent path traversal in args
  for (const arg of args) {
    if (arg.includes("..") || arg.startsWith("/")) {
      return {
        status: "failed",
        exitCode: 1,
        durationMs: 0,
        errorMessage: `Unsafe path argument rejected: ${arg}`,
        artifacts: [],
      };
    }
  }

  let bin: string | null = null;
  if (command === "ffmpeg") {
    bin = await getFfmpegBinaryPath();
  } else if (command === "ffprobe") {
    bin = await getFfprobeBinaryPath();
  } else if (command === "svgo") {
    bin = path.resolve(process.cwd(), "node_modules/.bin/svgo");
  } else if (command === "python3") {
    bin = "python3";
  } else if (command === "node") {
    bin = "node";
  } else {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: 0,
      errorMessage: `Command '${command}' is not in the registered allowlist`,
      artifacts: [],
    };
  }

  if (!bin) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: 0,
      errorMessage: `Binary for '${command}' is not installed on this worker`,
      artifacts: [],
    };
  }

  const proc = await runSandboxedProcess({
    cmd: bin,
    args,
    cwd: params.sandbox.dir,
    timeoutMs,
    onStdout: (c) => params.onLog("stdout", c),
    onStderr: (c) => params.onLog("stderr", c),
    isCancelled: params.isCancelled,
  });

  const outputs = await collectOutputArtifacts(params.sandbox);

  if (proc.cancelled) {
    return {
      status: "cancelled",
      exitCode: proc.exitCode,
      durationMs: proc.durationMs,
      errorMessage: "Command cancelled",
      artifacts: [],
    };
  }

  return {
    status: proc.exitCode === 0 ? "completed" : "failed",
    exitCode: proc.exitCode,
    durationMs: proc.durationMs,
    errorMessage:
      proc.exitCode === 0
        ? undefined
        : `Command exited with code ${proc.exitCode}`,
    artifacts: outputs,
  };
}
