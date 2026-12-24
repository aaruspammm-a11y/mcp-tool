import { NextResponse } from "next/server";
import { ensureSeeded } from "@/lib/db/seed";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await ensureSeeded();
    return NextResponse.json({
      ok: true,
      service: "chatgpt-execution-workspace",
      version: "1.0.0",
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
