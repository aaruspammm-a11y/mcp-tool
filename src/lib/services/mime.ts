import path from "node:path";

const EXT_TO_MIME: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".sh": "application/x-sh; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".zip": "application/zip",
  ".xml": "application/xml",
};

export function inferMimeType(filename: string, explicitType?: string): string {
  if (explicitType && explicitType.includes("/")) {
    return explicitType;
  }
  const ext = path.extname(filename).toLowerCase();
  if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  if (explicitType) {
    const normalized = explicitType.toLowerCase().replace(/^\./, "");
    const fromExt = EXT_TO_MIME[`.${normalized}`];
    if (fromExt) return fromExt;
  }
  return "application/octet-stream";
}
