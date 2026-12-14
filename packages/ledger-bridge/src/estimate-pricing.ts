import { sql } from 'drizzle-orm';
import { resolveLedgerAccess } from './access';
import { queryOne, type BridgeExecutor } from './executor';
import type { LedgerReader } from './types';

/** Call on the quote transaction. Never return a price or an estimate from a different account. */
export async function acceptedPricing(
  db: BridgeExecutor,
  who: LedgerReader,
  quote: { number: string; customerId: string; currency: string; totalCents: bigint },
) {
  const { rights } = await resolveLedgerAccess(db, who);
  if (!rights.includes('invoice:write') || !rights.includes('money:read')) return null;
  const row = await queryOne<{ id: string }>(
    db,
    sql`select id from ledger.estimates where org_id=${who.orgId} and customer_id=${quote.customerId} and number=${quote.number} and currency=${quote.currency} and total_cents=${quote.totalCents.toString()}::bigint and deleted_at is null and status='accepted' and (expires_on is null or expires_on>=current_date) for share`,
  );
  return row?.id ?? null;
}
