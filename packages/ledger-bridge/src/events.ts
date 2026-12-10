/**
 * Siblings tell Ledger something changed (docs/ledger/SPEC.md 9.1): WMS sent or changed a bill, Crew
 * approved hours, Pulse changed a month, Projects changed a program's output. One pending row per
 * kind and target (the `bridge_events_pending_key`), so a burst of changes is one piece of work;
 * Ledger's tick claims and processes it.
 *
 * Runs in its own savepoint and never throws, so a sibling's own write never fails because of
 * Ledger. A database without Ledger is a no op. Returns whether a row was written.
 */
import { sql } from 'drizzle-orm';
import { isUuid, queryOne, type BridgeExecutor } from './executor';
import { LEDGER_EVENT_KINDS, type LedgerEventKind } from './types';

export interface LedgerEventInput {
  readonly orgId: string;
  readonly kind: LedgerEventKind;
  readonly targetId: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export async function emitLedgerEvent(db: BridgeExecutor, input: LedgerEventInput): Promise<boolean> {
  if (!isUuid(input.orgId) || !(LEDGER_EVENT_KINDS as readonly string[]).includes(input.kind)) return false;
  const target = input.targetId.trim();
  if (!target || target.length > 200) return false;
  try {
    const present = await queryOne<{ ok: boolean }>(
      db,
      sql`select to_regclass('ledger.bridge_events') is not null as ok`,
    );
    if (!present?.ok) return false;
    const payload = JSON.stringify(input.payload ?? {});
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`insert into ledger.bridge_events (org_id, kind, target_id, payload)
            values (${input.orgId}::uuid, ${input.kind}, ${target}, ${payload}::jsonb)
            on conflict (org_id, kind, target_id) where processed_at is null
            do update set payload = excluded.payload, attempts = 0, last_error = null, parked_at = null, updated_at = now()`,
      );
      return true;
    });
  } catch {
    return false;
  }
}
