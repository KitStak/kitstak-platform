/**
 * The collections history of one customer (SPEC 6 `/customers/[id]`): reminders, promises,
 * statements and call notes, newest first, read from the audit trail. Needs `money:read`.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { formatIsoDate } from '@/lib/dates';
import { requireRight } from './access';
import { isUuid, type DomainContext } from './_shared';

export interface HistoryEvent {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly detail: string | null;
  readonly actor: string | null;
}

const TITLES: Readonly<Record<string, string>> = {
  'reminder.sent': 'Payment reminder sent',
  'promise.made': 'Promise to pay',
  'promise.kept': 'Promise kept',
  'promise.missed': 'Promise missed',
  'promise.cancelled': 'Promise cancelled',
  'statement.sent': 'Statement emailed',
  'collections.note': 'Call note',
};

export const customerHistory = scoped(async function customerHistory(
  ctx: DomainContext,
  customerId: string,
  limit = 30,
): Promise<readonly HistoryEvent[]> {
  await requireRight(ctx, 'money:read');
  if (!isUuid(customerId)) return [];
  const result = await db.execute<{
    id: string;
    at: string;
    verb: string;
    after: Record<string, unknown> | null;
    actor: string | null;
    tz: string;
  }>(
    sql`select a.id, a.created_at::text as at, a.verb, a.after, u.name as actor, s.timezone as tz
          from ledger.activity a left join core."user" u on u.id = a.actor_id join ledger.settings s on s.org_id = a.org_id
         where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'customer' and a.entity_id = ${customerId}::uuid
           and a.verb in ('reminder.sent', 'promise.made', 'promise.kept', 'promise.missed', 'promise.cancelled', 'statement.sent', 'collections.note')
         order by a.created_at desc limit ${limit}`,
  );
  return result.rows.map((row) => {
    const after = row.after ?? {};
    let detail: string | null = null;
    if (row.verb === 'collections.note' && typeof after.note === 'string') detail = after.note;
    else if (row.verb === 'reminder.sent' && Array.isArray(after.numbers))
      detail = `${after.manual ? 'Sent by hand' : 'Sent on schedule'}: ${after.numbers.join(', ')}`;
    else if (row.verb === 'promise.made' && typeof after.promisedDate === 'string')
      detail = `To pay by ${formatIsoDate(after.promisedDate)}${Array.isArray(after.invoices) ? ` for ${after.invoices.join(', ')}` : ''}`;
    else if (row.verb === 'statement.sent' && Array.isArray(after.to)) detail = `To ${after.to.join(', ')}`;
    const date = new Date(row.at);
    const local = Number.isNaN(date.getTime())
      ? row.at.slice(0, 10)
      : new Intl.DateTimeFormat('en-CA', {
          timeZone: row.tz || 'UTC',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(date);
    return { id: row.id, date: local, title: TITLES[row.verb] ?? row.verb, detail, actor: row.actor };
  });
});
