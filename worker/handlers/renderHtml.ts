import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sanitizeFilename } from "../../src/lib/security";
import { getChromeBinaryPath } from "../capabilities";
import type { HandlerResult } from "./executeCode";

const execFileAsync = promisify(execFile);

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
