import { sql } from 'drizzle-orm';
import { inboxRecovery } from '@kitstak/db/delivery-operations';
// Pulse claims read only the source kind and lease metadata. Each note wakes a fresh
// source pull, never a replay of its payload. A finished sibling is therefore safe.
// A pending sibling already owns the unique sync slot and must remain untouched.
export const pulseRecovery = inboxRecovery(
  'pulse',
  sql`pulse.bridge_events`,
  sql`processed_at is not null and last_error is not null and attempts>=5 and kind in ('wms_work_order_changed','crm_deal_stage_changed','pm_time_logged','pm_program_changed','ledger_doc_changed')`,
  sql`processed_at=null,claimed_at=null,last_error=null,updated_at=clock_timestamp()`,
  // A parked Pulse note is already done; its error is what lists it. The record of who dismissed
  // it keeps the attempts.
  sql`last_error=null,updated_at=clock_timestamp()`,
  sql`exists(select 1 from pulse.bridge_events pending where pending.org_id=parked.org_id
    and pending.kind=parked.kind and pending.target_id=parked.target_id and pending.processed_at is null)`,
  // A parked Pulse note is last written when its final try fails.
  sql`updated_at`,
);
