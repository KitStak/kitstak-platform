/**
 * In app notices (`crew.notifications`) and schedule email (`crew.outbox_email` sent through
 * `@kitstak/mail`), docs/crew/SPEC.md 5.8 and 12 Phase 2. No SMS in the first release.
 *
 * Email follows the platform rule of `resolveEmailProvider` (packages/mail):
 *   resend   a key and a sender are set: the row is sent, with its idempotency key as the dedupe key.
 *   outbox   local dev with no key (or EMAIL_PROVIDER=outbox): nothing leaves the machine; the row
 *            stays in crew.outbox_email as `skipped`, the record of what would have gone.
 *   none     production with no key: rows stay `pending` until a key is set.
 * Each row has a unique idempotency key per week, publish and person, so a publish emails once.
 */
import 'server-only';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { renderContent } from '@kitstak/mail/layout';
import { resendReady, resolveEmailProvider, sendWithResend, type EmailProvider } from '@kitstak/mail';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notifications, outboxEmail, people, settings } from '@/server/db/schema';
import { appUrl } from '@/server/env';
import { renderNotice, scheduleEmailParts, type NoticeKind } from '@/lib/notices';
import { inTx, rows, type DomainContext } from './_shared';
import { requireCrew } from './access';
import { logActivity } from './activity';
import { loadSettings } from './settings';

export interface NoticeInput {
  readonly userId: string;
  readonly kind: NoticeKind;
  readonly params: Record<string, unknown>;
  /** A path inside Crew. */
  readonly url: string;
  /**
   * What the notice is about (`noticeSubject`), such as one time off request or one week. A newer notice
   * about the same thing takes the place of the older one for that reader, so a list never shows the
   * same request or week twice.
   */
  readonly subject?: string;
}

/** The key of what a notice is about: `time_off:<id>`, `shift_request:<id>`, `week:<site>:<date>` and so on. */
export const noticeSubject = (
  type: 'time_off' | 'shift_request' | 'week' | 'schedule' | 'called_out' | 'cert',
  ...parts: readonly string[]
): string => [type, ...parts].join(':');

/** Notices that wait on someone: once their request is decided or gone, they leave every list. */
const WAITING_KINDS = ['time_off_asked', 'swap_asked'] as const;

export async function addNotices(
  tx: Executor,
  orgId: string,
  notices: readonly NoticeInput[],
): Promise<number> {
  if (notices.length === 0) return 0;
  const now = new Date();
  for (const notice of notices) {
    if (!notice.subject) continue;
    // The older notice about the same thing is put away (kept for the record, never shown again).
    await tx
      .update(notifications)
      .set({ archivedAt: now, updatedAt: now })
      .where(
        and(
          eq(notifications.orgId, orgId),
          eq(notifications.userId, notice.userId),
          isNull(notifications.archivedAt),
          sql`${notifications.params}->>'subject' = ${notice.subject}`,
        ),
      );
  }
  await tx.insert(notifications).values(
    notices.map((notice) => ({
      orgId,
      userId: notice.userId,
      kind: notice.kind,
      params: notice.subject ? { ...notice.params, subject: notice.subject } : notice.params,
      url: notice.url,
    })),
  );
  return notices.length;
}

/**
 * Puts away this reader's notices that no longer point at anything, before a list is read:
 *   - a waiting notice (time off asked, swap asked) whose request was decided, cancelled or removed;
 *   - an older copy of a notice with the very same words (rows from before subjects existed).
 * Returns how many were put away.
 */
export async function tidyNotices(executor: Executor, orgId: string, userId: string): Promise<number> {
  const decided = await rows<{ id: string }>(
    executor,
    sql`update crew.notifications n set archived_at = now(), updated_at = now()
         where n.org_id = ${orgId} and n.user_id = ${userId} and n.archived_at is null
           and n.kind in (${sql.join(
             WAITING_KINDS.map((kind) => sql`${kind}`),
             sql`, `,
           )})
           and not exists (
             select 1 from crew.time_off_requests r
               join crew.people p on p.org_id = r.org_id and p.id = r.person_id and p.deleted_at is null
              where n.kind = 'time_off_asked' and r.org_id = n.org_id and r.status = 'pending'
                and (case when n.params ? 'subject' then 'time_off:' || r.id::text = n.params->>'subject'
                          else r.start_date::text = n.params->>'startDate' and r.end_date::text = n.params->>'endDate'
                               and trim(coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name) = n.params->>'name' end)
             union all
             select 1 from crew.shift_requests q
              where n.kind = 'swap_asked' and q.org_id = n.org_id and q.status = 'pending'
                and (case when n.params ? 'subject' then 'shift_request:' || q.id::text = n.params->>'subject' else true end)
           )
       returning n.id`,
  );
  const repeats = await rows<{ id: string }>(
    executor,
    sql`update crew.notifications n set archived_at = now(), updated_at = now()
         where n.org_id = ${orgId} and n.user_id = ${userId} and n.archived_at is null
           and exists (
             select 1 from crew.notifications m
              where m.org_id = n.org_id and m.user_id = n.user_id and m.archived_at is null and m.kind = n.kind
                and m.params = n.params and coalesce(m.url, '') = coalesce(n.url, '')
                and (m.created_at, m.id) > (n.created_at, n.id)
           )
       returning n.id`,
  );
  return decided.length + repeats.length;
}

export interface EmailInput {
  readonly personId: string;
  readonly kind: 'schedule_published' | 'schedule_changed';
  readonly params: Record<string, unknown>;
  readonly idempotencyKey: string;
}

/** Queues schedule email. A key that was queued before is left alone (a retried publish sends nothing twice). */
export async function queueEmails(
  tx: Executor,
  orgId: string,
  emails: readonly EmailInput[],
): Promise<number> {
  if (emails.length === 0) return 0;
  const made = await tx
    .insert(outboxEmail)
    .values(
      emails.map((email) => ({
        orgId,
        personId: email.personId,
        kind: email.kind,
        params: email.params,
        idempotencyKey: email.idempotencyKey,
      })),
    )
    .onConflictDoNothing({ target: outboxEmail.idempotencyKey })
    .returning({ id: outboxEmail.id });
  return made.length;
}

export interface DeliveryResult {
  readonly provider: EmailProvider;
  readonly sent: number;
  readonly kept: number;
  readonly failed: number;
}

const MAX_ATTEMPTS = 5;

/** Sends (or keeps, per the provider rule above) this org's pending schedule email. Never throws. */
export const deliverScheduleEmail = scoped(async function deliverScheduleEmail(
  orgId: string,
  options: { readonly limit?: number; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<DeliveryResult> {
  const env = options.env ?? process.env;
  const provider = resolveEmailProvider(env);
  const result = { provider, sent: 0, kept: 0, failed: 0 };
  // A send that died half way is tried again after 10 minutes; its dedupe key keeps it to one email.
  const stuck = sql`(${outboxEmail.status} = 'sending' and ${outboxEmail.updatedAt} < now() - interval '10 minutes')`;
  try {
    const pending = await db
      .select({
        row: outboxEmail,
        email: people.email,
        notify: people.notifyEmail,
        status: people.status,
        deletedAt: people.deletedAt,
      })
      .from(outboxEmail)
      .leftJoin(people, and(eq(people.orgId, outboxEmail.orgId), eq(people.id, outboxEmail.personId)))
      .where(
        and(
          eq(outboxEmail.orgId, orgId),
          or(inArray(outboxEmail.status, ['pending', 'failed']), stuck),
          sql`${outboxEmail.attempts} < ${MAX_ATTEMPTS}`,
          inArray(outboxEmail.kind, ['schedule_published', 'schedule_changed']),
        ),
      )
      .orderBy(outboxEmail.createdAt)
      .limit(Math.min(options.limit ?? 200, 500));
    if (pending.length === 0) return result;
    if (provider === 'none') return result;
    if (provider === 'outbox' || !resendReady(env)) {
      const ids = pending.map((entry) => entry.row.id);
      await db
        .update(outboxEmail)
        .set({
          status: 'skipped',
          error: 'Kept in the local outbox: no mail key is set, so nothing was sent.',
          updatedAt: new Date(),
        })
        .where(and(eq(outboxEmail.orgId, orgId), inArray(outboxEmail.id, ids)));
      return { ...result, kept: ids.length };
    }
    const base = appUrl().replace(/\/+$/, '');
    for (const entry of pending) {
      const to = entry.email?.trim() ?? '';
      if (!to || entry.notify === false || entry.deletedAt !== null || entry.status === 'ended') {
        await db
          .update(outboxEmail)
          .set({
            status: 'skipped',
            error: 'No email address, email notices are off, or this person no longer works here.',
            updatedAt: new Date(),
          })
          .where(eq(outboxEmail.id, entry.row.id));
        result.kept += 1;
        continue;
      }
      const [claimed] = await db
        .update(outboxEmail)
        .set({ status: 'sending', attempts: sql`${outboxEmail.attempts} + 1`, updatedAt: new Date() })
        .where(
          and(
            eq(outboxEmail.id, entry.row.id),
            or(inArray(outboxEmail.status, ['pending', 'failed']), stuck),
          ),
        )
        .returning({ id: outboxEmail.id });
      if (!claimed) continue;
      const kind = entry.row.kind === 'schedule_changed' ? 'schedule_changed' : 'schedule_published';
      const parts = scheduleEmailParts(kind, entry.row.params);
      const rendered = renderContent({
        subject: parts.subject,
        preheader: parts.intro,
        heading: parts.heading,
        blocks: [
          { kind: 'text', text: parts.intro },
          ...(parts.rows.length > 0 ? [{ kind: 'facts' as const, rows: parts.rows }] : []),
        ],
        button: { label: 'Open My work', url: `${base}/me` },
        footer: 'You get this because your workplace runs its schedule in KitStak Crew.',
      });
      const sent = await sendWithResend(
        {
          to,
          audience: 'team',
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
          dedupeKey: entry.row.idempotencyKey,
        },
        { env },
      );
      if (sent.ok) {
        await db
          .update(outboxEmail)
          .set({ status: 'sent', sentAt: new Date(), error: null, updatedAt: new Date() })
          .where(eq(outboxEmail.id, entry.row.id));
        result.sent += 1;
      } else {
        await db
          .update(outboxEmail)
          .set({
            status: sent.kind === 'fatal' ? 'skipped' : 'failed',
            error: sent.error,
            updatedAt: new Date(),
          })
          .where(eq(outboxEmail.id, entry.row.id));
        result.failed += 1;
        if (sent.kind === 'config') break;
      }
    }
  } catch (error) {
    console.error('[crew] schedule email delivery failed', { orgId, error });
  }
  return result;
});

/* Reading notices ------------------------------------------------------------------------------- */

export interface NoticeDto {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string;
  readonly url: string | null;
  readonly read: boolean;
  readonly createdAt: string;
}

/** The signed in user's own notices, newest first, rendered for them. */
export const listMyNotices = scoped(async function listMyNotices(
  ctx: DomainContext,
  options: { readonly limit?: number } = {},
): Promise<{ readonly items: NoticeDto[]; readonly unread: number }> {
  await tidyNotices(db, ctx.orgId, ctx.userId);
  const found = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, ctx.orgId),
        eq(notifications.userId, ctx.userId),
        isNull(notifications.archivedAt),
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(options.limit ?? 20, 100));
  const [count] = await rows<{ n: number }>(
    db,
    sql`select count(*)::int as n from crew.notifications where org_id = ${ctx.orgId} and user_id = ${ctx.userId} and read_at is null and archived_at is null`,
  );
  return {
    items: found.map((row) => ({
      id: row.id,
      kind: row.kind,
      ...renderNotice(row.kind, row.params),
      url: row.url,
      read: row.readAt !== null,
      createdAt: row.createdAt.toISOString(),
    })),
    unread: count?.n ?? 0,
  };
});

export const unreadNoticeCount = scoped(async function unreadNoticeCount(
  ctx: DomainContext,
): Promise<number> {
  await tidyNotices(db, ctx.orgId, ctx.userId);
  const [count] = await rows<{ n: number }>(
    db,
    sql`select count(*)::int as n from crew.notifications where org_id = ${ctx.orgId} and user_id = ${ctx.userId} and read_at is null and archived_at is null`,
  );
  return count?.n ?? 0;
});

/** Marks the user's own notices read (all of them, or the ids given). */
export const markNoticesRead = scoped(async function markNoticesRead(
  ctx: DomainContext,
  ids?: readonly string[],
): Promise<{ readonly marked: number }> {
  const done = await db
    .update(notifications)
    .set({ readAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(notifications.orgId, ctx.orgId),
        eq(notifications.userId, ctx.userId),
        isNull(notifications.readAt),
        ids ? (ids.length > 0 ? inArray(notifications.id, [...ids]) : sql`false`) : undefined,
      ),
    )
    .returning({ id: notifications.id });
  return { marked: done.length };
});

/** Settings, Notifications: schedule email on or off for the workspace (in app notices always go). */
export const setScheduleEmail = scoped(async function setScheduleEmail(
  ctx: DomainContext,
  on: boolean,
): Promise<{ readonly scheduleEmail: boolean }> {
  await requireCrew(ctx, 'settings:manage');
  return inTx(async (tx) => {
    await loadSettings(ctx.orgId, tx);
    await tx
      .update(settings)
      .set({ scheduleEmail: on, updatedAt: new Date() })
      .where(eq(settings.orgId, ctx.orgId));
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'settings',
      after: { scheduleEmail: on },
    });
    return { scheduleEmail: on };
  });
});
