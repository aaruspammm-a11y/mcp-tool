import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkerAuth } from "@/lib/api/auth";
import { ensureTursoSchema, getTursoClient, isTursoEnabled } from "@/lib/db/turso";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";
import fs from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";

const ChunkSchema = z.object({
  artifactId: z.string().min(1),
  chunkIndex: z.number().int().min(0),
  dataBase64: z.string().min(1),
});

export async function POST(req: Request) {
  const denied = requireWorkerAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = ChunkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { artifactId, chunkIndex, dataBase64 } = parsed.data;
  if (isTursoEnabled()) {
    await ensureTursoSchema();
    const client = getTursoClient();
    await client.execute({
      sql: "INSERT OR REPLACE INTO artifact_chunks (artifact_id, chunk_index, data_base64) VALUES (?, ?, ?)",
      args: [artifactId, chunkIndex, dataBase64],
    });
  } else if (isFirestoreEnabled()) {
    const db = getFirestoreDb();
    await db
      .collection("artifact_blobs")
      .doc(artifactId)
      .collection("chunks")
      .doc(String(chunkIndex))
      .set({
        index: chunkIndex,
        dataBase64,
      });
  } else {
    const dir = path.resolve(process.cwd(), ".data/tmp_chunks", artifactId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, `${chunkIndex}.bin`),
      Buffer.from(dataBase64, "base64")
    );
  }

  return NextResponse.json({ ok: true, artifactId, chunkIndex });
}
