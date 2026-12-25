import type { Db } from '@/db/client';
import { auditLog } from '@/db/schema';

export interface AuditEntry {
  /** Null for the system (jobs, boot). */
  actorUserId: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  /** Never a secret, or anything a user typed that could hold one. */
  meta?: Record<string, unknown>;
}

/** Records a security-relevant action. Pass the transaction of the change so the two commit together. */
export async function writeAudit(db: Pick<Db, 'insert'>, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values(entry);
}
