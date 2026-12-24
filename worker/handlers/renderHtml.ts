import { sanitizeFilename } from "../../src/lib/security";
import type { HandlerResult } from "./executeCode";

export async function handleRenderHtml(params: {
  payload: Record<string, unknown>;
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
}): Promise<HandlerResult> {
  const start = Date.now();
  const html = String(params.payload.html || "");
  const css = String(params.payload.css || "");
  const js = String(params.payload.js || "");
  const title = String(params.payload.title || "Rendered Project");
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

  return {
    status: "failed",
    exitCode: 1,
    durationMs: Date.now() - start,
    errorMessage: `Export format '${exportFormat}' requires a headless browser (Playwright/Chromium), which is not installed on this worker. Use exportFormat='html' or connect a worker with browser capabilities.`,
    artifacts: [
      {
        filename: "bundle.html",
        data: Buffer.from(bundledHtml, "utf8"),
      },
    ],
  };
}
