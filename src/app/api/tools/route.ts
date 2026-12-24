import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/lib/api/auth";
import { listTools, setToolEnabled } from "@/lib/services/workers";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const tools = await listTools();
  return NextResponse.json({ tools });
}

const ToggleSchema = z.object({
  name: z.string().min(1),
  enabled: z.boolean(),
});

export async function PATCH(req: Request) {
  const auth = requireApiAuth(req);
  if (auth instanceof NextResponse) return auth;
  const body = await req.json().catch(() => null);
  const parsed = ToggleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  await setToolEnabled(parsed.data.name, parsed.data.enabled);
  const tools = await listTools();
  return NextResponse.json({ tools });
}
