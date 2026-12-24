import { getDbConnection } from "./index";
import { ensureTursoSchema, isTursoEnabled } from "./turso";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";

const DEFAULT_TOOLS = [
  {
    name: "python",
    category: "code-execution",
    description: "Execute Python 3 scripts in an isolated sandbox",
    enabled: true,
    requiresApproval: false,
    environment: "python",
  },
  {
    name: "node",
    category: "code-execution",
    description: "Execute JavaScript / TypeScript scripts via Node.js",
    enabled: true,
    requiresApproval: false,
    environment: "node",
  },
  {
    name: "bash",
    category: "code-execution",
    description: "Execute controlled shell commands inside the task sandbox",
    enabled: true,
    requiresApproval: false,
    environment: "bash",
  },
  {
    name: "ffmpeg",
    category: "media",
    description: "Render, transcode, trim, and extract frames/audio from video and audio",
    enabled: true,
    requiresApproval: false,
    environment: "media",
  },
  {
    name: "sharp",
    category: "image",
    description: "Resize, crop, compress, and convert PNG/JPEG/WebP/AVIF images",
    enabled: true,
    requiresApproval: false,
    environment: "media",
  },
  {
    name: "svg",
    category: "vector",
    description: "Validate, optimize (SVGO), rasterize (Resvg), and inspect SVG graphics",
    enabled: true,
    requiresApproval: false,
    environment: "svg",
  },
  {
    name: "pdf",
    category: "document",
    description: "Generate, merge, split, and inspect PDF documents",
    enabled: true,
    requiresApproval: false,
    environment: "pdf",
  },
  {
    name: "html-renderer",
    category: "browser",
    description: "Render HTML/CSS/JS projects and capture screenshots",
    enabled: true,
    requiresApproval: false,
    environment: "browser",
  },
  {
    name: "archive",
    category: "file",
    description: "Create ZIP archives from workspace artifacts",
    enabled: true,
    requiresApproval: false,
    environment: "node",
  },
];

let seeded = false;

export async function ensureSeeded(): Promise<void> {
  if (seeded) return;
  if (isTursoEnabled()) {
    await ensureTursoSchema();
  }
  if (isFirestoreEnabled()) {
    const fsDb = getFirestoreDb();
    const existing = await fsDb.collection("tool_registry").limit(1).get();
    if (existing.empty) {
      const batch = fsDb.batch();
      for (const tool of DEFAULT_TOOLS) {
        batch.set(fsDb.collection("tool_registry").doc(tool.name), {
          ...tool,
          updatedAt: new Date().toISOString(),
        });
      }
      await batch.commit();
    }
    seeded = true;
    return;
  }
  const { db, schema } = getDbConnection();

  await db
    .insert(schema.users)
    .values({
      id: "user_default",
      email: "owner@workspace.local",
      name: "Workspace Owner",
      role: "owner",
    })
    .onConflictDoNothing();

  await db
    .insert(schema.workspaces)
    .values({
      id: "ws_default",
      userId: "user_default",
      name: "Default Execution Workspace",
      slug: "default",
      storageQuotaBytes: 1073741824,
      maxExecutionTimeoutMs: 300000,
    })
    .onConflictDoNothing();

  for (const tool of DEFAULT_TOOLS) {
    await db
      .insert(schema.toolRegistry)
      .values({
        name: tool.name,
        category: tool.category,
        description: tool.description,
        enabled: tool.enabled,
        requiresApproval: tool.requiresApproval,
        environment: tool.environment,
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }

  seeded = true;
}
