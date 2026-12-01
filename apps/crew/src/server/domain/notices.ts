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
}

export async function addNotices(tx: Executor, orgId: string, notices: readonly NoticeInput[]): Promise<number> {
  if (notices.length === 0) return 0;
  await tx.insert(notifications).values(notices.map((notice) => ({ orgId, userId: notice.userId, kind: notice.kind, params: notice.params, url: notice.url })));
  return notices.length;
}

export interface EmailInput {
  readonly personId: string;
  readonly kind: 'schedule_published' | 'schedule_changed';
  readonly params: Record<string, unknown>;
  readonly idempotencyKey: string;
}

/** Queues schedule email. A key that was queued before is left alone (a retried publish sends nothing twice). */
export async function queueEmails(tx: Executor, orgId: string, emails: readonly EmailInput[]): Promise<number> {
  if (emails.length === 0) return 0;
  const made = await tx
    .insert(outboxEmail)
    .values(emails.map((email) => ({ orgId, personId: email.personId, kind: email.kind, params: email.params, idempotencyKey: email.idempotencyKey })))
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
export const deliverScheduleEmail = scoped(async function deliverScheduleEmail(orgId: string, options: { readonly limit?: number; readonly env?: NodeJS.ProcessEnv } = {}): Promise<DeliveryResult> {
  const env = options.env ?? process.env;
  const provider = resolveEmailProvider(env);
  const result = { provider, sent: 0, kept: 0, failed: 0 };
  // A send that died half way is tried again after 10 minutes; its dedupe key keeps it to one email.
  const stuck = sql`(${outboxEmail.status} = 'sending' and ${outboxEmail.updatedAt} < now() - interval '10 minutes')`;
  try {
    const pending = await db
      .select({ row: outboxEmail, email: people.email, notify: people.notifyEmail, status: people.status, deletedAt: people.deletedAt })
      .from(outboxEmail)
      .leftJoin(people, and(eq(people.orgId, outboxEmail.orgId), eq(people.id, outboxEmail.personId)))
      .where(and(eq(outboxEmail.orgId, orgId), or(inArray(outboxEmail.status, ['pending', 'failed']), stuck), sql`${outboxEmail.attempts} < ${MAX_ATTEMPTS}`, inArray(outboxEmail.kind, ['schedule_published', 'schedule_changed'])))
      .orderBy(outboxEmail.createdAt)
      .limit(Math.min(options.limit ?? 200, 500));
    if (pending.length === 0) return result;
    if (provider === 'none') return result;
    if (provider === 'outbox' || !resendReady(env)) {
      const ids = pending.map((entry) => entry.row.id);
      await db.update(outboxEmail).set({ status: 'skipped', error: 'Kept in the local outbox: no mail key is set, so nothing was sent.', updatedAt: new Date() }).where(and(eq(outboxEmail.orgId, orgId), inArray(outboxEmail.id, ids)));
      return { ...result, kept: ids.length };
    }
    const base = appUrl().replace(/\/+$/, '');
    for (const entry of pending) {
      const to = entry.email?.trim() ?? '';
      if (!to || entry.notify === false || entry.deletedAt !== null || entry.status === 'ended') {
        await db.update(outboxEmail).set({ status: 'skipped', error: 'No email address, email notices are off, or this person no longer works here.', updatedAt: new Date() }).where(eq(outboxEmail.id, entry.row.id));
        result.kept += 1;
        continue;
      }
      const [claimed] = await db
        .update(outboxEmail)
        .set({ status: 'sending', attempts: sql`${outboxEmail.attempts} + 1`, updatedAt: new Date() })
        .where(and(eq(outboxEmail.id, entry.row.id), or(inArray(outboxEmail.status, ['pending', 'failed']), stuck)))
        .returning({ id: outboxEmail.id });
      if (!claimed) continue;
      const kind = entry.row.kind === 'schedule_changed' ? 'schedule_changed' : 'schedule_published';
      const parts = scheduleEmailParts(kind, entry.row.params);
      const rendered = renderContent({
        subject: parts.subject,
        preheader: parts.intro,
        heading: parts.heading,
        blocks: [{ kind: 'text', text: parts.intro }, ...(parts.rows.length > 0 ? [{ kind: 'facts' as const, rows: parts.rows }] : [])],
        button: { label: 'Open My work', url: `${base}/me` },
        footer: 'You get this because your workplace runs its schedule in KitStak Crew.',
      });
      const sent = await sendWithResend({ to, subject: rendered.subject, text: rendered.text, html: rendered.html, dedupeKey: entry.row.idempotencyKey }, { env });
      if (sent.ok) {
        await db.update(outboxEmail).set({ status: 'sent', sentAt: new Date(), error: null, updatedAt: new Date() }).where(eq(outboxEmail.id, entry.row.id));
        result.sent += 1;
      } else {
        await db.update(outboxEmail).set({ status: sent.kind === 'fatal' ? 'skipped' : 'failed', error: sent.error, updatedAt: new Date() }).where(eq(outboxEmail.id, entry.row.id));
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
export const listMyNotices = scoped(async function listMyNotices(ctx: DomainContext, options: { readonly limit?: number } = {}): Promise<{ readonly items: NoticeDto[]; readonly unread: number }> {
  const found = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.userId, ctx.userId), isNull(notifications.archivedAt)))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(options.limit ?? 20, 100));
  const [count] = await rows<{ n: number }>(db, sql`select count(*)::int as n from crew.notifications where org_id = ${ctx.orgId} and user_id = ${ctx.userId} and read_at is null and archived_at is null`);
  return {
    items: found.map((row) => ({ id: row.id, kind: row.kind, ...renderNotice(row.kind, row.params), url: row.url, read: row.readAt !== null, createdAt: row.createdAt.toISOString() })),
    unread: count?.n ?? 0,
  };
});

export const unreadNoticeCount = scoped(async function unreadNoticeCount(ctx: DomainContext): Promise<number> {
  const [count] = await rows<{ n: number }>(db, sql`select count(*)::int as n from crew.notifications where org_id = ${ctx.orgId} and user_id = ${ctx.userId} and read_at is null and archived_at is null`);
  return count?.n ?? 0;
});

/** Marks the user's own notices read (all of them, or the ids given). */
export const markNoticesRead = scoped(async function markNoticesRead(ctx: DomainContext, ids?: readonly string[]): Promise<{ readonly marked: number }> {
  const done = await db
    .update(notifications)
    .set({ readAt: new Date(), updatedAt: new Date() })
    .where(and(eq(notifications.orgId, ctx.orgId), eq(notifications.userId, ctx.userId), isNull(notifications.readAt), ids ? (ids.length > 0 ? inArray(notifications.id, [...ids]) : sql`false`) : undefined))
    .returning({ id: notifications.id });
  return { marked: done.length };
});

/** Settings, Notifications: schedule email on or off for the workspace (in app notices always go). */
export const setScheduleEmail = scoped(async function setScheduleEmail(ctx: DomainContext, on: boolean): Promise<{ readonly scheduleEmail: boolean }> {
  await requireCrew(ctx, 'settings:manage');
  return inTx(async (tx) => {
    await loadSettings(ctx.orgId, tx);
    await tx.update(settings).set({ scheduleEmail: on, updatedAt: new Date() }).where(eq(settings.orgId, ctx.orgId));
    await logActivity(tx, ctx, { verb: 'settings.changed', entityType: 'settings', after: { scheduleEmail: on } });
    return { scheduleEmail: on };
  });
});
