import { sql } from 'drizzle-orm';
import { resolveLedgerAccess } from './access';
import { query, queryOne, type BridgeExecutor } from './executor';
import type { LedgerReader } from './types';

/** One line of an accepted estimate, as the quote keeps it. Money and quantities are text, as stored. */
export interface PricedLine {
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly amountCents: string;
  readonly taxCents: string;
}

/** Who may see the prices of an estimate. */
export async function mayReadPricing(db: BridgeExecutor, who: LedgerReader): Promise<boolean> {
  return (await resolveLedgerAccess(db, who)).rights.includes('money:read');
}

/** Call on the quote transaction. Never return a price or an estimate from a different account. */
export async function acceptedPricing(
  db: BridgeExecutor,
  who: LedgerReader,
  quote: { number: string; customerId: string; currency: string; totalCents: bigint },
): Promise<{ id: string; lines: PricedLine[] } | null> {
  const { rights } = await resolveLedgerAccess(db, who);
  if (!rights.includes('invoice:write') || !rights.includes('money:read')) return null;
  const row = await queryOne<{ id: string }>(
    db,
    sql`select id from ledger.estimates where org_id=${who.orgId} and customer_id=${quote.customerId} and number=${quote.number} and currency=${quote.currency} and total_cents=${quote.totalCents.toString()}::bigint and deleted_at is null and status='accepted' and (expires_on is null or expires_on>=current_date) for share`,
  );
  if (!row) return null;
  // Ledger refuses to edit an accepted estimate, and the row above is held until the quote is saved.
  const lines = await query<PricedLine>(
    db,
    sql`select description, quantity::text as "quantity", unit_price::text as "unitPrice", amount_cents::text as "amountCents", tax_cents::text as "taxCents"
          from ledger.estimate_lines where org_id=${who.orgId} and estimate_id=${row.id} order by position, id`,
  );
  return { id: row.id, lines };
}
