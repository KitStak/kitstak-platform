/** Core's immutable, organization-scoped audit trail. Readers must authorize history
 * access before calling this module. Use a transaction executor to share commit fate. */
import { sql } from 'drizzle-orm';
import { isUuid, isoTimestampOf, queryRows, type Executor } from './programs/executor';

export const AUDIT_SOURCES = ['core', 'portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type AuditSource = (typeof AUDIT_SOURCES)[number];
type AuditDb = Pick<Executor, 'execute'>;

export interface AuditInput {
  readonly orgId: string;
  readonly actorId: string | null;
  readonly source: AuditSource;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly changes?: readonly string[];
}
export interface AuditEvent extends AuditInput {
  readonly id: string;
  readonly at: string;
  readonly changes: string[];
}

export interface AuditQuery {
  readonly orgId: string;
  readonly source?: AuditSource;
  readonly actorId?: string;
  readonly action?: string;
  readonly entityType?: string;
  readonly entityId?: string;
  readonly before?: string;
  readonly limit?: number;
}

export function isAuditCursor(value: string): boolean {
  return isUuid(value);
}

/** Restricted service connections can add their own request denials only. Business
 * and identity events are projected by the database at their source of truth.
 * No raw request data, values, headers, labels or arbitrary metadata are accepted. */
export async function writeAudit(db: AuditDb, input: AuditInput): Promise<void> {
  const { orgId, actorId, source, action, entityType, entityId, changes = [] } = input;
  if (
    !isUuid(orgId) ||
    (actorId !== null && !isUuid(actorId)) ||
    !AUDIT_SOURCES.includes(source) ||
    action !== 'auth.forbidden' ||
    entityType !== 'organization' ||
    entityId !== orgId ||
    !Array.isArray(changes) ||
    changes.length !== 0
  )
    throw new Error('Invalid audit event');
  await db.execute(sql`insert into core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
    values (${orgId}::uuid,${actorId}::uuid,${source},${action},${entityType},${entityId}::uuid)`);
}

export async function listAudit(
  db: AuditDb,
  query: AuditQuery,
): Promise<{ events: AuditEvent[]; nextCursor: string | null }> {
  const { orgId, source, actorId, action, entityType, entityId, before, limit = 50 } = query;
  if (
    !isUuid(orgId) ||
    [actorId, entityId, before].some((id) => id !== undefined && !isUuid(id)) ||
    (source !== undefined && !AUDIT_SOURCES.includes(source)) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new Error('Invalid audit query');
  const filters = [sql`e.org_id=${orgId}::uuid`];
  if (source !== undefined) filters.push(sql`e.source=${source}`);
  if (actorId !== undefined) filters.push(sql`e.actor_id=${actorId}::uuid`);
  if (action !== undefined) filters.push(sql`e.action=${action}`);
  if (entityType !== undefined) filters.push(sql`e.entity_type=${entityType}`);
  if (entityId !== undefined) filters.push(sql`e.entity_id=${entityId}::uuid`);
  // Keep microsecond precision and bind the cursor lookup to every filter, including the org.
  const where = sql.join(filters, sql` and `);
  const page =
    before === undefined
      ? sql``
      : sql`and (e.occurred_at,e.id) < (
    select e.occurred_at,e.id from core.audit_events e where ${where} and e.id=${before}::uuid)`;
  const rows = await queryRows<AuditEvent>(
    db,
    sql`
    select e.id,e.occurred_at as at,e.org_id as "orgId",e.actor_id as "actorId",e.source,
           e.action,e.entity_type as "entityType",e.entity_id as "entityId",e.changes
    from core.audit_events e where ${where} ${page}
    order by e.occurred_at desc,e.id desc limit ${limit + 1}`,
  );
  const events = rows.slice(0, limit).map((row) => ({ ...row, at: isoTimestampOf(row.at)! }));
  return { events, nextCursor: rows.length > limit ? events[limit - 1]!.id : null };
}
