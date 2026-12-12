/**
 * Siblings tell Ledger something changed (docs/ledger/SPEC.md 9.1): WMS sent or changed a bill, Crew
 * approved hours, Pulse changed a month, Projects changed a program's output. One pending row per
 * kind and target (the `bridge_events_pending_key`), so a burst of changes is one piece of work;
 * Ledger's tick claims and processes it. Ledger reads the source's current state when it processes a
 * row, so the latest state always wins.
 *
 * A note that lands on a row that is still pending replaces its payload, resets `attempts` to 0 and
 * keeps the claim. Ledger marks a row processed only when `attempts` is still the value its claim
 * set, so a change noted while Ledger was working on the row is never dropped: the row stays pending
 * and is taken again. A payload with a `changes` list keeps the earlier notes' changes in front of
 * its own, so Ledger can say everything that happened since it last looked.
 *
 * Runs in its own savepoint and never throws, so a sibling's own write never fails because of
 * Ledger. Call it inside the sibling's own transaction: a change that rolls back takes its note with
 * it. A database without Ledger is a no op. Returns whether a row was written.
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

/** The most changes one pending row keeps (the newest). */
export const MAX_EVENT_CHANGES = 20;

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
        sql`insert into ledger.bridge_events as pending (org_id, kind, target_id, payload)
            values (${input.orgId}::uuid, ${input.kind}, ${target}, ${payload}::jsonb)
            on conflict (org_id, kind, target_id) where processed_at is null
            do update set
              payload = case
                when jsonb_typeof(excluded.payload -> 'changes') = 'array' and jsonb_typeof(pending.payload -> 'changes') = 'array'
                then jsonb_set(excluded.payload, '{changes}', (
                  select coalesce(jsonb_agg(c.value order by c.n), '[]'::jsonb)
                    from (select value, n from jsonb_array_elements((pending.payload -> 'changes') || (excluded.payload -> 'changes')) with ordinality as c0(value, n)
                           order by n desc limit ${MAX_EVENT_CHANGES}) c))
                else excluded.payload
              end,
              attempts = 0, last_error = null, parked_at = null, updated_at = now()`,
      );
      return true;
    });
  } catch {
    return false;
  }
}
