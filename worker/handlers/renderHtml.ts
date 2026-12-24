import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { sanitizeFilename } from "../../src/lib/security";
import { getChromeBinaryPath, getFfmpegBinaryPath } from "../capabilities";
import type { HandlerResult } from "./executeCode";

const execFileAsync = promisify(execFile);

async function captureMotionGraphicsFrames(params: {
  chromeBin: string;
  htmlUrl: string;
  outDir: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
}): Promise<number> {
  const port = 19222 + Math.floor(Math.random() * 1000);
  const chrome = spawn(
    params.chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      `--remote-debugging-port=${port}`,
      `--window-size=${params.width},${params.height}`,
      params.htmlUrl,
    ],
    { stdio: "ignore" }
  );

  try {
    let wsUrl: string | null = null;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const list = (await res.json()) as Array<{
          type?: string;
          webSocketDebuggerUrl?: string;
        }>;
        const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!wsUrl) throw new Error("Failed to connect to Chrome DevTools Protocol");

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("CDP WebSocket error")));
    });

    let msgId = 1;
    const sendCdp = (method: string, cdpParams: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = msgId++;
        const onMsg = (ev: MessageEvent) => {
          const data = JSON.parse(String(ev.data)) as {
            id?: number;
            result?: Record<string, unknown>;
            error?: { message?: string };
          };
          if (data.id === id) {
            ws.removeEventListener("message", onMsg);
            if (data.error) reject(new Error(data.error.message || "CDP error"));
            else resolve(data.result || {});
          }
        };
        ws.addEventListener("message", onMsg);
        ws.send(JSON.stringify({ id, method, params: cdpParams }));
      });

    await sendCdp("Emulation.setDeviceMetricsOverride", {
      width: params.width,
      height: params.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 250));

    const totalFrames = Math.max(1, Math.round(params.fps * params.durationSeconds));
    const frameIntervalMs = 1000 / params.fps;

    for (let f = 0; f < totalFrames; f++) {
      const tSec = f / params.fps;
      await sendCdp("Runtime.evaluate", {
        expression: `if (typeof window.__setTime === "function") { window.__setTime(${tSec}); }`,
      });
      const shot = (await sendCdp("Page.captureScreenshot", {
        format: "png",
      })) as { data: string };
      const framePath = path.join(
        params.outDir,
        `frame_${String(f).padStart(5, "0")}.png`
      );
      await fs.writeFile(framePath, Buffer.from(shot.data, "base64"));
      await new Promise((r) => setTimeout(r, Math.min(40, frameIntervalMs)));
    }

    ws.close();
    return totalFrames;
  } finally {
    try {
      chrome.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

export async function handleRenderHtml(params: {
  payload: Record<string, unknown>;
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
}): Promise<HandlerResult> {
  const start = Date.now();
  const html = String(params.payload.html || "");
  const css = String(params.payload.css || "");
  const js = String(params.payload.js || "");
  const title = String(params.payload.title || "Rendered Project");
  const width = Number(params.payload.width || 1280);
  const height = Number(params.payload.height || 720);
  const exportFormat = String(params.payload.exportFormat || "html");
  const fps = Math.min(60, Math.max(1, Number(params.payload.fps || 24)));
  const durationSeconds = Math.min(
    15,
    Math.max(0.5, Number(params.payload.durationSeconds || 3))
  );
  const outputFilename = sanitizeFilename(
    String(
      params.payload.outputFilename ||
        (exportFormat === "html" ? "index.html" : `render.${exportFormat}`)
    )
  );

  const bundledHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</title>
  <style>
${css}
  </style>
</head>
<body>
${html}
  <script>
${js}
  </script>
</body>
</html>`;

  if (exportFormat === "html") {
    params.onLog("system", `Bundled HTML project (${bundledHtml.length} bytes)`);
    return {
      status: "completed",
      exitCode: 0,
      durationMs: Date.now() - start,
      artifacts: [
        {
          filename: outputFilename,
          data: Buffer.from(bundledHtml, "utf8"),
          metadata: { title, bundled: true },
        },
      ],
      result: { format: "html", title },
    };
  }

  const chromeBin = await getChromeBinaryPath();
  if (!chromeBin) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: `Export format '${exportFormat}' requires headless Chrome/Chromium, which is not installed on this worker.`,
      artifacts: [
        {
          filename: "bundle.html",
          data: Buffer.from(bundledHtml, "utf8"),
        },
      ],
    };
  }

  const tmpDir = path.join(os.tmpdir(), `chrome_render_${crypto.randomUUID()}`);
  await fs.mkdir(tmpDir, { recursive: true });
  const htmlPath = path.join(tmpDir, "index.html");
  const outPath = path.join(tmpDir, outputFilename);

  try {
    await fs.writeFile(htmlPath, bundledHtml, "utf8");

    if (exportFormat === "mp4" || exportFormat === "webm") {
      const ffmpeg = await getFfmpegBinaryPath();
      if (!ffmpeg) {
        return {
          status: "failed",
          exitCode: 1,
          durationMs: Date.now() - start,
          errorMessage: "FFmpeg is required to encode motion graphics video",
          artifacts: [],
        };
      }
      const framesDir = path.join(tmpDir, "frames");
      await fs.mkdir(framesDir, { recursive: true });
      const totalFrames = await captureMotionGraphicsFrames({
        chromeBin,
        htmlUrl: `file://${htmlPath}`,
        outDir: framesDir,
        width,
        height,
        fps,
        durationSeconds,
      });
      await execFileAsync(
        ffmpeg,
        [
          "-y",
          "-framerate",
          String(fps),
          "-i",
          path.join(framesDir, "frame_%05d.png"),
          "-c:v",
          exportFormat === "mp4" ? "libx264" : "libvpx-vp9",
          "-pix_fmt",
          "yuv420p",
          outPath,
        ],
        { timeout: 120000 }
      );
      const outBytes = await fs.readFile(outPath);
      params.onLog(
        "system",
        `Rendered ${totalFrames} motion-graphics frames -> ${outputFilename} (${outBytes.length} bytes)`
      );
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [
          {
            filename: outputFilename,
            data: outBytes,
            metadata: { title, format: exportFormat, width, height, fps, durationSeconds },
          },
        ],
        result: { format: exportFormat, title, width, height, fps, durationSeconds },
      };
    }

    const args = [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      `--window-size=${width},${height}`,
    ];

    if (exportFormat === "pdf") {
      args.push("--no-pdf-header-footer", `--print-to-pdf=${outPath}`);
    } else if (exportFormat === "png") {
      args.push(`--screenshot=${outPath}`);
    } else {
      return {
        status: "failed",
        exitCode: 1,
        durationMs: Date.now() - start,
        errorMessage: `Unsupported exportFormat: ${exportFormat}`,
        artifacts: [],
      };
    }

    args.push(`file://${htmlPath}`);
    await execFileAsync(chromeBin, args, { timeout: 30000 });
    const outBytes = await fs.readFile(outPath);
    params.onLog(
      "system",
      `Rendered ${exportFormat.toUpperCase()} via headless Chrome (${outBytes.length} bytes)`
    );

    return {
      status: "completed",
      exitCode: 0,
      durationMs: Date.now() - start,
      artifacts: [
        {
          filename: outputFilename,
          data: outBytes,
          metadata: { title, format: exportFormat, width, height },
        },
      ],
      result: { format: exportFormat, title, width, height },
    };
  } catch (err) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
      artifacts: [],
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
