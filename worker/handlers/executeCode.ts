import fs from "node:fs";
import path from "node:path";
import {
  collectOutputArtifacts,
  runSandboxedProcess,
  SandboxContext,
  writeSandboxFile,
} from "../sandbox";

export interface HandlerResult {
  status: "completed" | "failed" | "cancelled";
  exitCode: number;
  durationMs: number;
  errorMessage?: string;
  artifacts: Array<{
    filename: string;
    data: Buffer;
    metadata?: Record<string, unknown>;
  }>;
  result?: Record<string, unknown>;
}

export async function handleExecuteCode(params: {
  sandbox: SandboxContext;
  payload: Record<string, unknown>;
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
  isCancelled: () => Promise<boolean>;
}): Promise<HandlerResult> {
  const language = String(params.payload.language || "python");
  const code = String(params.payload.code || "");
  const timeoutMs = Math.min(
    Number(process.env.MAX_EXECUTION_TIMEOUT_MS || 300000),
    Math.max(1000, Number(params.payload.timeoutMs || 30000))
  );

  let scriptName = "main.py";
  let cmd = "python3";
  let args: string[] = [];

  if (language === "python") {
    scriptName = "__run_script.py";
    const venvPy = path.resolve(process.cwd(), "worker/.venv/bin/python3");
    cmd = fs.existsSync(venvPy) ? venvPy : "python3";
    args = [scriptName];
  } else if (language === "javascript") {
    const looksLikeEsm = /^\s*(import|export)\b/m.test(code);
    scriptName = looksLikeEsm ? "__run_script.mjs" : "__run_script.js";
    cmd = "node";
    args = [scriptName];
  } else if (language === "typescript") {
    scriptName = "__run_script.ts";
    cmd = path.resolve(process.cwd(), "node_modules/.bin/tsx");
    args = [scriptName];
  } else if (language === "bash") {
    scriptName = "__run_script.sh";
    cmd = "bash";
    args = [scriptName];
  } else {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: 0,
      errorMessage: `Unsupported language: ${language}`,
      artifacts: [],
    };
  }

  await writeSandboxFile(params.sandbox, scriptName, Buffer.from(code, "utf8"));

  const proc = await runSandboxedProcess({
    cmd,
    args,
    cwd: params.sandbox.dir,
    timeoutMs,
    onStdout: (c) => params.onLog("stdout", c),
    onStderr: (c) => params.onLog("stderr", c),
    isCancelled: params.isCancelled,
  });

  const outputs = await collectOutputArtifacts(
    params.sandbox,
    new Set([scriptName])
  );

  if (proc.cancelled) {
    return {
      status: "cancelled",
      exitCode: proc.exitCode,
      durationMs: proc.durationMs,
      errorMessage: "Task was cancelled by user",
      artifacts: [],
    };
  }

  if (proc.timedOut) {
    return {
      status: "failed",
      exitCode: proc.exitCode,
      durationMs: proc.durationMs,
      errorMessage: `Execution timed out after ${timeoutMs}ms`,
      artifacts: outputs,
    };
  }

  return {
    status: proc.exitCode === 0 ? "completed" : "failed",
    exitCode: proc.exitCode,
    durationMs: proc.durationMs,
    errorMessage:
      proc.exitCode === 0
        ? undefined
        : `Process exited with code ${proc.exitCode}`,
    artifacts: outputs,
  };
}
