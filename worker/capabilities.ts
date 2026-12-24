import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { WorkerCapabilities } from "../src/lib/services/workers";

const execFileAsync = promisify(execFile);

async function probeBinary(
  cmd: string,
  args: string[]
): Promise<{ available: boolean; version?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: 5000 });
    const firstLine = (stdout || stderr || "").split("\n")[0]?.trim();
    return { available: true, version: firstLine || undefined };
  } catch {
    return { available: false };
  }
}

export async function getFfmpegBinaryPath(): Promise<string | null> {
  try {
    const mod = await import("ffmpeg-static");
    const p = mod.default || (mod as unknown as { path?: string }).path;
    if (typeof p === "string" && p.length > 0) return p;
  } catch {
    // fallback to system ffmpeg
  }
  const sys = await probeBinary("ffmpeg", ["-version"]);
  return sys.available ? "ffmpeg" : null;
}

export async function getFfprobeBinaryPath(): Promise<string | null> {
  try {
    const mod = await import("ffprobe-static");
    const p = mod.path || (mod.default as { path?: string })?.path;
    if (typeof p === "string" && p.length > 0) return p;
  } catch {
    // fallback to system ffprobe
  }
  const sys = await probeBinary("ffprobe", ["-version"]);
  return sys.available ? "ffprobe" : null;
}

export async function getChromeBinaryPath(): Promise<string | null> {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean) as string[];

  const fs = await import("node:fs");
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export async function probeWorkerCapabilities(): Promise<WorkerCapabilities> {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const venvPy = path.resolve(process.cwd(), "worker/.venv/bin/python3");
  const hasVenv = fs.existsSync(venvPy);
  const [python, node, ffmpegBin, chromeBin] = await Promise.all([
    probeBinary(hasVenv ? venvPy : "python3", ["--version"]),
    probeBinary("node", ["--version"]),
    getFfmpegBinaryPath(),
    getChromeBinaryPath(),
  ]);

  const ffmpeg = ffmpegBin
    ? await probeBinary(ffmpegBin, ["-version"])
    : { available: false };

  return {
    python,
    node,
    bash: { available: process.platform !== "win32" },
    ffmpeg,
    sharp: { available: true },
    pdf: { available: true },
    svg: {
      available: true,
      rasterization: true,
      optimization: true,
    },
    browser: {
      available: Boolean(chromeBin),
      engine: chromeBin ? "chromium-headless" : undefined,
    },
    audio: { available: ffmpeg.available },
    video: { available: ffmpeg.available },
    archive: { available: true },
    supportedFormats: [
      "py",
      "js",
      "ts",
      "sh",
      "html",
      "css",
      "svg",
      "png",
      "jpg",
      "jpeg",
      "webp",
      "pdf",
      "zip",
      ...(ffmpeg.available ? ["mp4", "webm", "gif", "mp3", "wav"] : []),
    ],
    installedLibraries: [
      "sharp",
      "pdf-lib",
      "@resvg/resvg-js",
      "svgo",
      "archiver",
      "fast-xml-parser",
      ...(ffmpeg.available ? ["ffmpeg-static", "ffprobe-static"] : []),
      ...(hasVenv
        ? ["pillow", "numpy", "opencv-python-headless", "matplotlib", "reportlab"]
        : []),
    ],
  };
}
