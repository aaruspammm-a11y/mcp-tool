import sharp from "sharp";
import { sanitizeFilename } from "../../src/lib/security";
import type { HandlerResult } from "./executeCode";
import type { InputArtifactData } from "./processFile";

interface CompositeLayer {
  artifactId: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  blend?: "over" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "soft-light";
  brightness?: number;
  saturation?: number;
  removeBackgroundColor?: {
    r: number;
    g: number;
    b: number;
    tolerance?: number;
  };
}

async function removeColorKey(
  bytes: Buffer,
  key: { r: number; g: number; b: number; tolerance?: number }
): Promise<Buffer> {
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const tol = key.tolerance ?? 45;
  const softEdge = Math.max(10, tol * 0.35);

  for (let i = 0; i < data.length; i += 4) {
    const dr = data[i] - key.r;
    const dg = data[i + 1] - key.g;
    const db = data[i + 2] - key.b;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist < tol) {
      data[i + 3] = 0;
    } else if (dist < tol + softEdge) {
      const factor = (dist - tol) / softEdge;
      data[i + 3] = Math.round(data[i + 3] * factor);
    }
  }

  return sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

export async function handleCompositeImage(params: {
  payload: Record<string, unknown>;
  inputs: InputArtifactData[];
  onLog: (stream: "stdout" | "stderr" | "system", msg: string) => void;
}): Promise<HandlerResult> {
  const start = Date.now();
  const inputById = new Map(params.inputs.map((i) => [i.id, i]));
  const bgId = params.payload.backgroundArtifactId
    ? String(params.payload.backgroundArtifactId)
    : undefined;
  const layers = (params.payload.layers as CompositeLayer[]) || [];
  const exportFormat = String(params.payload.exportFormat || "png").toLowerCase();
  const outputFilename = sanitizeFilename(
    String(params.payload.outputFilename || `composite.${exportFormat}`)
  );

  let base: sharp.Sharp;
  if (bgId && inputById.has(bgId)) {
    base = sharp(inputById.get(bgId)!.bytes).ensureAlpha();
  } else {
    const w = Number(params.payload.width || 1280);
    const h = Number(params.payload.height || 720);
    const bgHex = String(params.payload.backgroundColor || "#ffffff");
    base = sharp({
      create: {
        width: w,
        height: h,
        channels: 4,
        background: bgHex,
      },
    });
  }

  const compositeInputs: sharp.OverlayOptions[] = [];
  for (const layer of layers) {
    const inp = inputById.get(layer.artifactId);
    if (!inp) {
      return {
        status: "failed",
        exitCode: 1,
        durationMs: Date.now() - start,
        errorMessage: `Layer artifact ${layer.artifactId} not found`,
        artifacts: [],
      };
    }

    let layerBuf = inp.bytes;
    if (layer.removeBackgroundColor) {
      layerBuf = await removeColorKey(layerBuf, layer.removeBackgroundColor);
    }

    let layerPipe = sharp(layerBuf).ensureAlpha();
    if (layer.width || layer.height) {
      layerPipe = layerPipe.resize(layer.width, layer.height, { fit: "inside" });
    }
    if (layer.brightness !== undefined || layer.saturation !== undefined) {
      layerPipe = layerPipe.modulate({
        brightness: layer.brightness ?? 1,
        saturation: layer.saturation ?? 1,
      });
    }

    compositeInputs.push({
      input: await layerPipe.png().toBuffer(),
      left: Math.round(layer.x ?? 0),
      top: Math.round(layer.y ?? 0),
      blend: layer.blend ?? "over",
    });
  }

  let outPipe = base.composite(compositeInputs);
  if (exportFormat === "jpeg" || exportFormat === "jpg") {
    outPipe = outPipe.jpeg({ quality: 92 });
  } else if (exportFormat === "webp") {
    outPipe = outPipe.webp({ quality: 92 });
  } else {
    outPipe = outPipe.png();
  }

  const outBytes = await outPipe.toBuffer();
  const meta = await sharp(outBytes).metadata();
  params.onLog(
    "system",
    `Composited ${layers.length} layer(s) -> ${outputFilename} (${meta.width}x${meta.height})`
  );

  return {
    status: "completed",
    exitCode: 0,
    durationMs: Date.now() - start,
    artifacts: [
      {
        filename: outputFilename,
        data: outBytes,
        metadata: { width: meta.width, height: meta.height, format: meta.format },
      },
    ],
  };
}
