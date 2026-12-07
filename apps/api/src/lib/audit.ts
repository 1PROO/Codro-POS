import { auditLogs, type Database } from '@codro/db';

export type DbOrTx = Pick<Database, 'insert'>;

export interface AuditLogInput {
  storeId: string;
  actorId: string | null;
  approverId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

export async function writeAuditLog(
  db: DbOrTx,
  input: AuditLogInput,
): Promise<void> {
  await db.insert(auditLogs).values({
    storeId: input.storeId,
    actorId: input.actorId,
    approverId: input.approverId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    metadata: input.metadata ?? {},
    ipAddress: input.ipAddress ?? null,
  });
}
