import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/api/auth";
import { listWorkers } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const workers = await listWorkers();
  return NextResponse.json({ workers });
}
