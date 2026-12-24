import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { Resvg } from "@resvg/resvg-js";
import { optimize as optimizeSvg } from "svgo";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import archiver from "archiver";
import { PassThrough } from "node:stream";
import { sanitizeFilename } from "../../src/lib/security";
import { getFfmpegBinaryPath, getFfprobeBinaryPath } from "../capabilities";
import {
  collectOutputArtifacts,
  runSandboxedProcess,
  SandboxContext,
} from "../sandbox";
import type { HandlerResult } from "./executeCode";

export interface InputArtifactData {
  id: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

async function createZipBuffer(
  files: Array<{ filename: string; bytes: Buffer }>
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = new PassThrough();
    stream.on("data", (c) => chunks.push(Buffer.from(c)));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);

    const archive = archiver("zip", { zlib: { level: 9 } });
    archive.on("error", reject);
    archive.pipe(stream);
    for (const f of files) {
      archive.append(f.bytes, { name: f.filename });
    }
    archive.finalize();
  });
}

async function generatePdfFromText(params: {
  title?: string;
  text: string;
}): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  if (params.title) pdfDoc.setTitle(params.title);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 612;
  const pageHeight = 792;
  const margin = 54;
  const maxWidth = pageWidth - margin * 2;
  const fontSize = 11;
  const lineHeight = 16;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  if (params.title) {
    page.drawText(params.title, {
      x: margin,
      y,
      size: 18,
      font: boldFont,
      color: rgb(0.1, 0.1, 0.12),
    });
    y -= 28;
  }

  const rawLines = params.text.split("\n");
  for (const rawLine of rawLines) {
    const words = rawLine.split(/\s+/);
    let current = "";
    const wrapped: string[] = [];
    for (const w of words) {
      const candidate = current ? `${current} ${w}` : w;
      if (font.widthOfTextAtSize(candidate, fontSize) > maxWidth && current) {
        wrapped.push(current);
        current = w;
      } else {
        current = candidate;
      }
    }
    wrapped.push(current);

    for (const line of wrapped) {
      if (y < margin + lineHeight) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
      }
      if (line.trim()) {
        page.drawText(line, {
          x: margin,
          y,
          size: fontSize,
          font,
          color: rgb(0.15, 0.15, 0.18),
        });
      }
      y -= lineHeight;
    }
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

export async function handleProcessFile(params: {
  sandbox: SandboxContext;
  payload: Record<string, unknown>;
  inputs: InputArtifactData[];
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
  isCancelled: () => Promise<boolean>;
}): Promise<HandlerResult> {
  const start = Date.now();
  const operation = String(params.payload.operation || "");
  const parameters = (params.payload.parameters as Record<string, unknown>) || {};
  const outputFormat = params.payload.outputFormat
    ? String(params.payload.outputFormat).toLowerCase()
    : undefined;
  const outputFilenameRaw = params.payload.outputFilename
    ? String(params.payload.outputFilename)
    : undefined;

  let primary = params.inputs[0];
  if (!primary && operation === "generate_pdf") {
    const fallbackText = String(
      parameters.text || parameters.content || parameters.title || "Generated PDF"
    );
    primary = {
      id: "inline_text",
      filename: "document.txt",
      mimeType: "text/plain",
      bytes: Buffer.from(fallbackText, "utf8"),
    };
  }
  if (!primary) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: "Primary input file not found",
      artifacts: [],
    };
  }

  const baseName = path.parse(primary.filename).name;

  try {
    if (operation === "resize_image" || operation === "compress_image" || operation === "convert_image") {
      let pipeline = sharp(primary.bytes);
      if (operation === "resize_image") {
        const width = parameters.width ? Number(parameters.width) : undefined;
        const height = parameters.height ? Number(parameters.height) : undefined;
        pipeline = pipeline.resize(width, height, {
          fit: (parameters.fit as "cover" | "contain" | "fill" | "inside" | "outside") || "inside",
        });
      }
      const fmt = outputFormat || (operation === "convert_image" ? "png" : undefined);
      const quality = parameters.quality ? Number(parameters.quality) : 80;

      if (fmt === "jpeg" || fmt === "jpg") {
        pipeline = pipeline.jpeg({ quality });
      } else if (fmt === "webp") {
        pipeline = pipeline.webp({ quality });
      } else if (fmt === "png") {
        pipeline = pipeline.png({ compressionLevel: 9 });
      } else if (operation === "compress_image") {
        const meta = await sharp(primary.bytes).metadata();
        if (meta.format === "jpeg") pipeline = pipeline.jpeg({ quality });
        else if (meta.format === "webp") pipeline = pipeline.webp({ quality });
        else pipeline = pipeline.png({ compressionLevel: 9 });
      }

      const outBuf = await pipeline.toBuffer();
      const outMeta = await sharp(outBuf).metadata();
      const ext = outMeta.format || fmt || "png";
      const outName = sanitizeFilename(
        outputFilenameRaw || `${baseName}_${operation}.${ext}`
      );
      params.onLog(
        "system",
        `Processed image -> ${outName} (${outMeta.width}x${outMeta.height}, ${outBuf.length} bytes)`
      );
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [
          {
            filename: outName,
            data: outBuf,
            metadata: {
              width: outMeta.width,
              height: outMeta.height,
              format: outMeta.format,
            },
          },
        ],
      };
    }

    if (operation === "svg_to_png") {
      const svgText = primary.bytes.toString("utf8");
      const width = parameters.width ? Number(parameters.width) : undefined;
      const resvg = new Resvg(svgText, width ? { fitTo: { mode: "width", value: width } } : undefined);
      const pngData = resvg.render().asPng();
      const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.png`);
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [{ filename: outName, data: Buffer.from(pngData) }],
      };
    }

    if (operation === "png_to_svg") {
      const meta = await sharp(primary.bytes).metadata();
      const w = meta.width || 512;
      const h = meta.height || 512;
      const b64 = primary.bytes.toString("base64");
      const mime = primary.mimeType.startsWith("image/") ? primary.mimeType : "image/png";
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">\n  <image href="data:${mime};base64,${b64}" width="${w}" height="${h}" />\n</svg>`;
      const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.svg`);
      params.onLog(
        "system",
        "Created SVG with embedded raster image (note: raster-embedded wrapper, not true path vectorization)"
      );
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [
          {
            filename: outName,
            data: Buffer.from(svg, "utf8"),
            metadata: { isTrueVector: false, vectorizationType: "raster-embedded" },
          },
        ],
        result: { isTrueVector: false, vectorizationType: "raster-embedded" },
      };
    }

    if (operation === "optimize_svg") {
      const optimized = optimizeSvg(primary.bytes.toString("utf8"), {
        multipass: true,
      });
      const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.min.svg`);
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [{ filename: outName, data: Buffer.from(optimized.data, "utf8") }],
      };
    }

    if (operation === "generate_pdf") {
      const text = String(parameters.text || primary.bytes.toString("utf8"));
      const title = parameters.title ? String(parameters.title) : undefined;
      const pdfBuf = await generatePdfFromText({ title, text });
      const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.pdf`);
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [{ filename: outName, data: pdfBuf }],
      };
    }

    if (operation === "merge_pdfs") {
      const merged = await PDFDocument.create();
      for (const inp of params.inputs) {
        const doc = await PDFDocument.load(inp.bytes);
        const copied = await merged.copyPages(doc, doc.getPageIndices());
        copied.forEach((p) => merged.addPage(p));
      }
      const outBuf = Buffer.from(await merged.save());
      const outName = sanitizeFilename(outputFilenameRaw || "merged.pdf");
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [{ filename: outName, data: outBuf }],
      };
    }

    if (operation === "split_pdf") {
      const src = await PDFDocument.load(primary.bytes);
      const artifacts = [];
      for (let i = 0; i < src.getPageCount(); i++) {
        const single = await PDFDocument.create();
        const [page] = await single.copyPages(src, [i]);
        single.addPage(page);
        artifacts.push({
          filename: sanitizeFilename(`${baseName}_page_${i + 1}.pdf`),
          data: Buffer.from(await single.save()),
        });
      }
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts,
      };
    }

    if (operation === "create_zip") {
      const zipBuf = await createZipBuffer(
        params.inputs.map((i) => ({ filename: i.filename, bytes: i.bytes }))
      );
      const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.zip`);
      return {
        status: "completed",
        exitCode: 0,
        durationMs: Date.now() - start,
        artifacts: [{ filename: outName, data: zipBuf }],
      };
    }

    if (
      operation === "extract_audio" ||
      operation === "extract_frames" ||
      operation === "extract_contact_sheet" ||
      operation === "transcode_media"
    ) {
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

      const inPath = path.join(params.sandbox.dir, primary.filename);
      await fs.writeFile(inPath, primary.bytes);
      params.sandbox.inputFilenames.add(primary.filename);

      let args: string[] = [];
      if (operation === "extract_audio") {
        const ext = outputFormat || "mp3";
        const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.${ext}`);
        args = ["-y", "-i", primary.filename, "-vn", outName];
      } else if (operation === "extract_frames") {
        const fps = parameters.fps ? String(Number(parameters.fps)) : "1";
        args = ["-y", "-i", primary.filename, "-vf", `fps=${fps}`, "frame_%04d.png"];
      } else if (operation === "extract_contact_sheet") {
        const cols = Math.min(5, Math.max(2, Number(parameters.columns || 3)));
        const rows = Math.min(5, Math.max(2, Number(parameters.rows || 3)));
        const totalFrames = cols * rows;
        let duration = 9;
        try {
          const ffprobe = await getFfprobeBinaryPath();
          if (ffprobe) {
            const { execFile } = await import("node:child_process");
            const { promisify } = await import("node:util");
            const { stdout } = await promisify(execFile)(ffprobe, [
              "-v",
              "quiet",
              "-show_entries",
              "format=duration",
              "-of",
              "default=noprint_wrappers=1:nokey=1",
              inPath,
            ]);
            const parsedDur = Number(stdout.trim());
            if (Number.isFinite(parsedDur) && parsedDur > 0) duration = parsedDur;
          }
        } catch {
          // fallback
        }
        const fps = (totalFrames / Math.max(0.5, duration)).toFixed(4);
        const outName = sanitizeFilename(
          outputFilenameRaw || `${baseName}_contact_sheet.png`
        );
        args = [
          "-y",
          "-i",
          primary.filename,
          "-vf",
          `fps=${fps},scale=360:-1,tile=${cols}x${rows}`,
          "-frames:v",
          "1",
          outName,
        ];
      } else {
        const ext = outputFormat || "mp4";
        const outName = sanitizeFilename(outputFilenameRaw || `${baseName}.${ext}`);
        args = ["-y", "-i", primary.filename, outName];
      }

      const proc = await runSandboxedProcess({
        cmd: ffmpeg,
        args,
        cwd: params.sandbox.dir,
        timeoutMs: 120000,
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
          proc.exitCode === 0 ? undefined : `FFmpeg exited with ${proc.exitCode}`,
        artifacts: outputs,
      };
    }

    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: `Unsupported file processing operation: ${operation}`,
      artifacts: [],
    };
  } catch (err) {
    return {
      status: "failed",
      exitCode: 1,
      durationMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
      artifacts: [],
    };
  }
}
