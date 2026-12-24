import fs from "node:fs/promises";
import path from "node:path";
import { sanitizeFilename } from "../../src/lib/security";
import { getFfmpegBinaryPath } from "../capabilities";
import {
  collectOutputArtifacts,
  runSandboxedProcess,
  SandboxContext,
} from "../sandbox";
import type { HandlerResult } from "./executeCode";
import type { InputArtifactData } from "./processFile";

interface ColorGradeOptions {
  preset?: "cinematic" | "warm" | "cool" | "bw" | "vibrant";
  brightness?: number;
  contrast?: number;
  saturation?: number;
  gamma?: number;
  vignette?: boolean;
}

export async function handleEditVideo(params: {
  sandbox: SandboxContext;
  payload: Record<string, unknown>;
  inputs: InputArtifactData[];
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
  isCancelled: () => Promise<boolean>;
}): Promise<HandlerResult> {
  const start = Date.now();
  const ffmpeg = await getFfmpegBinaryPath();
  if (!ffmpeg) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: "FFmpeg is not installed on this worker",
      artifacts: [],
    };
  }

  const primary = params.inputs[0];
  if (!primary) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: "Input video artifact not found",
      artifacts: [],
    };
  }

  const inName = `__input_${primary.filename}`;
  await fs.writeFile(path.join(params.sandbox.dir, inName), primary.bytes);
  params.sandbox.inputFilenames.add(inName);

  const exportFormat = String(params.payload.exportFormat || "mp4");
  const outputFilename = sanitizeFilename(
    String(params.payload.outputFilename || `edited.${exportFormat}`)
  );

  const startTime = params.payload.startTime
    ? Number(params.payload.startTime)
    : undefined;
  const endTime = params.payload.endTime
    ? Number(params.payload.endTime)
    : undefined;
  const speedFactor = params.payload.speedFactor
    ? Number(params.payload.speedFactor)
    : undefined;
  const width = params.payload.width ? Number(params.payload.width) : undefined;
  const height = params.payload.height ? Number(params.payload.height) : undefined;
  const colorGrade = (params.payload.colorGrade as ColorGradeOptions) || {};
  const audioArtifactId = params.payload.audioArtifactId
    ? String(params.payload.audioArtifactId)
    : undefined;

  const args: string[] = ["-y"];
  if (startTime !== undefined && startTime >= 0) {
    args.push("-ss", String(startTime));
  }
  args.push("-i", inName);
  if (endTime !== undefined && endTime > (startTime ?? 0)) {
    args.push("-t", String(endTime - (startTime ?? 0)));
  }

  const audioInput = audioArtifactId
    ? params.inputs.find((i) => i.id === audioArtifactId)
    : undefined;
  if (audioInput) {
    const audioName = `__audio_${audioInput.filename}`;
    await fs.writeFile(path.join(params.sandbox.dir, audioName), audioInput.bytes);
    params.sandbox.inputFilenames.add(audioName);
    args.push("-i", audioName);
  }

  const vf: string[] = [];
  if (speedFactor && speedFactor > 0 && speedFactor !== 1) {
    vf.push(`setpts=${(1 / speedFactor).toFixed(4)}*PTS`);
  }
  if (width || height) {
    const w = width ?? -2;
    const h = height ?? -2;
    vf.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease`);
  }

  // Color grading presets + fine controls
  let brightness = colorGrade.brightness ?? 0;
  let contrast = colorGrade.contrast ?? 1;
  let saturation = colorGrade.saturation ?? 1;
  let gamma = colorGrade.gamma ?? 1;

  if (colorGrade.preset === "cinematic") {
    contrast *= 1.15;
    saturation *= 0.88;
    vf.push("colorbalance=rs=-0.03:gs=0.0:bs=0.05:rh=0.04:gh=0.02:bh=-0.02");
  } else if (colorGrade.preset === "warm") {
    vf.push("colorbalance=rs=0.06:gs=0.02:bs=-0.05:rh=0.06:gh=0.02:bh=-0.04");
  } else if (colorGrade.preset === "cool") {
    vf.push("colorbalance=rs=-0.05:gs=0.0:bs=0.06:rh=-0.04:gh=0.02:bh=0.06");
  } else if (colorGrade.preset === "bw") {
    saturation = 0;
    contrast *= 1.1;
  } else if (colorGrade.preset === "vibrant") {
    saturation *= 1.35;
    contrast *= 1.08;
  }

  if (
    brightness !== 0 ||
    contrast !== 1 ||
    saturation !== 1 ||
    gamma !== 1
  ) {
    vf.push(
      `eq=brightness=${brightness.toFixed(2)}:contrast=${contrast.toFixed(
        2
      )}:saturation=${saturation.toFixed(2)}:gamma=${gamma.toFixed(2)}`
    );
  }

  if (colorGrade.vignette) {
    vf.push("vignette=PI/4");
  }

  if (vf.length > 0) {
    args.push("-vf", vf.join(","));
  }

  if (audioInput) {
    args.push("-map", "0:v:0", "-map", "1:a:0", "-shortest");
  } else if (speedFactor && speedFactor >= 0.5 && speedFactor <= 2.0 && speedFactor !== 1) {
    args.push("-af", `atempo=${speedFactor.toFixed(2)}`);
  }

  if (exportFormat === "mp4") {
    args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", outputFilename);
  } else {
    args.push(outputFilename);
  }

  params.onLog("system", `Running FFmpeg video edit: ${args.join(" ")}`);
  const proc = await runSandboxedProcess({
    cmd: ffmpeg,
    args,
    cwd: params.sandbox.dir,
    timeoutMs: 180000,
    onStdout: (c) => params.onLog("stdout", c),
    onStderr: (c) => params.onLog("stderr", c),
    isCancelled: params.isCancelled,
  });

  const outputs = await collectOutputArtifacts(params.sandbox);
  return {
    status: proc.exitCode === 0 ? "completed" : "failed",
    exitCode: proc.exitCode,
    durationMs: Date.now() - start,
    errorMessage:
      proc.exitCode === 0
        ? undefined
        : `FFmpeg edit exited with code ${proc.exitCode}`,
    artifacts: outputs,
  };
}
