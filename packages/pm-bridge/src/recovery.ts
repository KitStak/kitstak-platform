import { sql } from 'drizzle-orm';
import { inboxRecovery } from '@kitstak/db/delivery-operations';
export const projectsRecovery = inboxRecovery(
  'projects',
  sql`pm.integration_events`,
  sql`processed_at is null and attempts>=5 and (claimed_until is null or claimed_until<now())`,
  sql`claimed_until=null,error=null`,
  sql`processed_at=now(),claimed_until=null`,
);
