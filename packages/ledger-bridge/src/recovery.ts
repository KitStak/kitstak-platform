import { sql } from 'drizzle-orm';
import { inboxRecovery } from '@kitstak/db/delivery-operations';
export const ledgerRecovery = inboxRecovery(
  'ledger',
  sql`ledger.bridge_events`,
  sql`processed_at is null and parked_at is not null and kind in ('wms_bill_sent','wms_bill_changed') and (claimed_until is null or claimed_until<now())`,
  sql`parked_at=null,claimed_until=null,claimed_at=null,last_error=null,updated_at=clock_timestamp()`,
  // Cleared like a finished note, so the 90 day cleanup of done notes takes it.
  sql`processed_at=clock_timestamp(),parked_at=null,last_error=null,claimed_until=null,claimed_at=null,updated_at=clock_timestamp()`,
  undefined,
  sql`parked_at`,
);
