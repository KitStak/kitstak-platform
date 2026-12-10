/**
 * The shared invite door for the F-46 resend tests: the real `check` from @kitstak/billing (the
 * owner only rule, the verified inviter, seats, the daily cap) on the given handle, and a spy for
 * `send` so no email is rendered.
 */
import { sql } from 'drizzle-orm';
import { inviteDoor, type BillingDb, type InviteDoor } from '@kitstak/billing/server';
import type { AppDb } from '@/server/api/db';
import { seededDb, type SeededDb } from '../foundation-f3/fixtures';

/**
 * The WMS fixture database with the one billing table the invite check reads (no paid plan). With
 * it the resend runs the shared check in full, as it does against the real database.
 */
export async function seededWithBilling(): Promise<SeededDb> {
  const seeded = await seededDb();
  await seeded.db.execute(
    sql`CREATE TABLE IF NOT EXISTS core.billing_subscriptions (org_id uuid PRIMARY KEY, status text NOT NULL)`,
  );
  return seeded;
}

export function testInviteDoor(send: InviteDoor['send']): (db: AppDb) => InviteDoor {
  return (db) => ({
    check: inviteDoor({
      db: db as unknown as BillingDb,
      portalUrl: 'http://portal.test',
      allowAll: () => false,
      // Every fixture account counts as made before the verified email rule.
      verifiedEmailSince: new Date('2100-01-01T00:00:00Z'),
    }).check,
    send,
  });
}
