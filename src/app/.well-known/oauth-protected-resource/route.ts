import { NextResponse } from "next/server";
import { getPublicAppUrl } from "@/lib/security/oauth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const base = getPublicAppUrl(req);
  return NextResponse.json(
    {
      resource: `${base}/api/mcp`,
      authorization_servers: [base],
      scopes_supported: ["mcp:tools"],
      bearer_methods_supported: ["header"],
    },
    {
      headers: {
        "Access-Control-Allow-Origin": "*",
      },
    }
  );
}
