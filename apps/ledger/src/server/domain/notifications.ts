/**
 * In app notifications (docs/ledger/SPEC.md 5.7): a promise to pay missed, a write off waiting for
 * approval. Kept by the shared notification service (`@kitstak/notifications`,
 * `core.notification_items`, Ledger's rows only) as `{ kind, params }` and worded per reader here,
 * so a reader without `money:read` never sees an amount (3.3).
 */
import 'server-only';
import type { SQL } from 'drizzle-orm';
import {
  addNotifications,
  countUnreadNotifications,
  listNotifications as listItems,
  markNotificationsRead as markItemsRead,
} from '@kitstak/notifications';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { actorUserId, type DomainContext } from './_shared';

export interface NotificationRow {
  readonly id: string;
  readonly text: string;
  readonly url: string | null;
  readonly unread: boolean;
  readonly at: string;
}

function words(kind: string, params: Record<string, unknown>, seesMoney: boolean): string {
  const amount =
    seesMoney && typeof params.amountCents === 'string' ? ` for ${formatCents(params.amountCents)}` : '';
  if (kind === 'promise.missed')
    return `${String(params.customer ?? 'A customer')} missed their promise to pay${amount} by ${formatIsoDate(String(params.promisedDate ?? ''))}. Reminders started again.`;
  if (kind === 'writeoff.waiting')
    return `A write off${amount} on ${String(params.number ?? 'an invoice')} is waiting for your approval.`;
  const bill = `${String(params.number ?? 'A bill')} from ${String(params.vendor ?? 'a vendor')}`;
  const by = typeof params.by === 'string' && params.by ? ` by ${params.by}` : '';
  if (kind === 'bill.approval_requested') return `${bill} is waiting for your approval. Sent${by}.`;
  if (kind === 'bill.sent_back') return `${bill} was sent back${by}. See the note, fix it and send it again.`;
  if (kind === 'bill.approved') return `${bill} was approved${by}.`;
  const expense = String(params.number ?? 'An expense');
  const own = typeof params.amountCents === 'string' ? ` for ${formatCents(params.amountCents)}` : '';
  if (kind === 'expense.approval_requested')
    return `${expense}${typeof params.merchant === 'string' && params.merchant ? ` from ${params.merchant}` : ''}${own} is waiting for your approval. Sent${by}.`;
  if (kind === 'expense.approved')
    return params.kind === 'card'
      ? `Your expense ${expense} was approved${by}.`
      : `Your expense ${expense} was approved${by}. It will be paid back to you.`;
  if (kind === 'expense.rejected')
    return `Your expense ${expense} was sent back${by}. See the note, fix it and send it again.`;
  if (kind === 'expense.voided') return `Your expense ${expense} was voided${by}.`;
  if (kind === 'expense.paid')
    return `Your expense ${expense}${own} was paid back on ${formatIsoDate(String(params.paidOn ?? ''))}.`;
  const label = String(params.label ?? 'A record');
  if (kind === 'sync.parked')
    return `${label} did not go to QuickBooks after several tries. See why and send it again.`;
  if (kind === 'sync.conflict')
    return `${label} was changed in QuickBooks after Ledger sent it. Pick which version to keep.`;
  if (kind === 'sync.made_in_remote')
    return `${label} was made in QuickBooks, not in Ledger. Bring it in or ignore it.`;
  if (kind === 'sync.needs_reconnect')
    return 'QuickBooks asked to sign in again. Nothing is sent until someone connects it again.';
  return 'Something in Ledger needs you.';
}

/**
 * One notification of a kind to each of these people, inside the caller's transaction. Runs as
 * whoever the caller runs as, so a guarded caller reaches only its own workspace.
 */
export const notifyPeople = scoped(async function notifyPeople(
  ex: { execute(query: SQL): Promise<unknown> },
  orgId: string,
  userIds: readonly (string | null | undefined)[],
  kind: string,
  params: Record<string, unknown>,
  url: string,
): Promise<void> {
  const people = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (people.length === 0) return;
  await addNotifications(
    ex,
    { orgId, app: 'ledger' },
    people.map((userId) => ({ userId, kind, params, url })),
  );
}, 1);

/** The reader's latest notifications, newest first. */
export const listNotifications = scoped(async function listNotifications(
  ctx: DomainContext,
  seesMoney: boolean,
  limit = 20,
): Promise<{ readonly rows: readonly NotificationRow[]; readonly unread: number }> {
  const userId = actorUserId(ctx);
  if (!userId) return { rows: [], unread: 0 };
  const reader = { orgId: ctx.orgId, userId, app: 'ledger' } as const;
  const items = await listItems(db, reader, { limit });
  const unread = await countUnreadNotifications(db, reader);
  return {
    rows: items.map((item) => ({
      id: item.id,
      text: words(item.kind, item.params, seesMoney),
      url: item.url,
      unread: item.readAt === null,
      at: item.createdAt.toISOString(),
    })),
    unread,
  };
});

/** Marks every notification of the reader read. */
export const markNotificationsRead = scoped(async function markNotificationsRead(
  ctx: DomainContext,
): Promise<void> {
  const userId = actorUserId(ctx);
  if (!userId) return;
  await markItemsRead(db, { orgId: ctx.orgId, userId, app: 'ledger' });
});
