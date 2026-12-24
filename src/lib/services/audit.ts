import crypto from "node:crypto";
import { getDbConnection } from "@/lib/db";
import { ensureSeeded } from "@/lib/db/seed";

export interface AuditInput {
  workspaceId: string;
  userId: string;
  actor: "mcp" | "dashboard" | "worker" | "system";
  action: string;
  resourceType: string;
  resourceId?: string;
  details?: Record<string, unknown>;
}

export async function recordAuditEvent(input: AuditInput): Promise<void> {
  await ensureSeeded();
  const { db, schema } = getDbConnection();
  await db.insert(schema.auditEvents).values({
    id: `aud_${crypto.randomUUID()}`,
    workspaceId: input.workspaceId,
    userId: input.userId,
    actor: input.actor,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    detailsJson: input.details ? JSON.stringify(input.details) : null,
    createdAt: new Date(),
  });
}
