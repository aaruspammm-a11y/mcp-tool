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

interface VideoScene {
  type: "image" | "video" | "color";
  artifactId?: string;
  color?: string;
  durationSeconds?: number;
  textOverlay?: string;
}

export async function handleRenderVideo(params: {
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

  const width = Number(params.payload.width || 1280);
  const height = Number(params.payload.height || 720);
  const fps = Number(params.payload.fps || 30);
  const exportFormat = String(params.payload.exportFormat || "mp4");
  const outputFilename = sanitizeFilename(
    String(params.payload.outputFilename || `output.${exportFormat}`)
  );
  const scenes = (params.payload.scenes as VideoScene[]) || [];
  const audioArtifactId = params.payload.audioArtifactId
    ? String(params.payload.audioArtifactId)
    : undefined;

  if (scenes.length === 0) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: "At least one scene is required",
      artifacts: [],
    };
  }

  const inputById = new Map(params.inputs.map((i) => [i.id, i]));
  const segmentFiles: string[] = [];

  for (let idx = 0; idx < scenes.length; idx++) {
    const scene = scenes[idx];
    const dur = Math.max(0.5, Number(scene.durationSeconds || 3));
    const segName = `__seg_${idx}.mp4`;
    const scaleFilter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;

    let args: string[] = [];
    if (scene.type === "color" || !scene.artifactId) {
      const hex = (scene.color || "#111827").replace(/^#/, "0x");
      args = [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=${hex}:s=${width}x${height}:r=${fps}:d=${dur}`,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        segName,
      ];
    } else {
      const asset = inputById.get(scene.artifactId);
      if (!asset) {
        return {
          status: "failed",
          exitCode: 1,
          durationMs: Date.now() - start,
          errorMessage: `Missing artifact ${scene.artifactId} for scene ${idx}`,
          artifacts: [],
        };
      }
      const localName = `__asset_${idx}_${asset.filename}`;
      await fs.writeFile(path.join(params.sandbox.dir, localName), asset.bytes);
      params.sandbox.inputFilenames.add(localName);

      if (scene.type === "image") {
        args = [
          "-y",
          "-loop",
          "1",
          "-i",
          localName,
          "-t",
          String(dur),
          "-vf",
          scaleFilter,
          "-r",
          String(fps),
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          segName,
        ];
      } else {
        args = [
          "-y",
          "-i",
          localName,
          "-t",
          String(dur),
          "-vf",
          scaleFilter,
          "-r",
          String(fps),
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          segName,
        ];
      }
    }

    const segProc = await runSandboxedProcess({
      cmd: ffmpeg,
      args,
      cwd: params.sandbox.dir,
      timeoutMs: 120000,
      onStdout: (c) => params.onLog("stdout", c),
      onStderr: (c) => params.onLog("stderr", c),
      isCancelled: params.isCancelled,
    });

    if (segProc.exitCode !== 0) {
      return {
        status: segProc.cancelled ? "cancelled" : "failed",
        exitCode: segProc.exitCode,
        durationMs: Date.now() - start,
        errorMessage: `Failed rendering scene ${idx} (exit ${segProc.exitCode})`,
        artifacts: [],
      };
    }

    segmentFiles.push(segName);
    params.sandbox.inputFilenames.add(segName);
  }

  const concatList = segmentFiles.map((f) => `file '${f}'`).join("\n");
  await fs.writeFile(path.join(params.sandbox.dir, "__concat.txt"), concatList);
  params.sandbox.inputFilenames.add("__concat.txt");

  const finalArgs = ["-y", "-f", "concat", "-safe", "0", "-i", "__concat.txt"];
  if (audioArtifactId && inputById.has(audioArtifactId)) {
    const audio = inputById.get(audioArtifactId)!;
    const audioFile = `__audio_${audio.filename}`;
    await fs.writeFile(path.join(params.sandbox.dir, audioFile), audio.bytes);
    params.sandbox.inputFilenames.add(audioFile);
    finalArgs.push("-i", audioFile, "-shortest");
  }

  if (exportFormat === "mp4") {
    finalArgs.push("-c:v", "libx264", "-pix_fmt", "yuv420p", outputFilename);
  } else {
    finalArgs.push(outputFilename);
  }

  const finalProc = await runSandboxedProcess({
    cmd: ffmpeg,
    args: finalArgs,
    cwd: params.sandbox.dir,
    timeoutMs: 180000,
    onStdout: (c) => params.onLog("stdout", c),
    onStderr: (c) => params.onLog("stderr", c),
    isCancelled: params.isCancelled,
  });

  const outputs = await collectOutputArtifacts(params.sandbox);
  return {
    status: finalProc.exitCode === 0 ? "completed" : "failed",
    exitCode: finalProc.exitCode,
    durationMs: Date.now() - start,
    errorMessage:
      finalProc.exitCode === 0
        ? undefined
        : `FFmpeg final render exited with ${finalProc.exitCode}`,
    artifacts: outputs,
  };
}
