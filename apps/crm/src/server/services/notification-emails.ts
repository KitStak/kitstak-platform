/**
 * Notification emails. The scheduler (GET /api/v1/cron/notification-emails, every 5 minutes) calls
 * `deliverNotificationEmails`.
 *
 * For each person with unhandled notifications:
 *   1. Rows they already read, and events whose Email switch is off (Profile, Notifications), are
 *      marked handled.
 *   2. People who never signed in, left the org, or chose "Never email me" have every row marked
 *      handled, so a first sign in does not bring a pile of old mail.
 *   3. If their next email is due (email frequency and quiet hours), one email lists what is left.
 * Mail goes out only for orgs where the CRM is at full access: background work that sends mail runs
 * only at full access (architecture decision LC-2, owner review OR-41, in
 * docs/architecture/SUBSCRIPTION_LIFECYCLE.md once PR #231 merges). Rows of a view only or locked org
 * are marked handled without an email, on purpose: the notifications stay in the inbox, and mailing a
 * backlog of stale notices when access returns would help no one. A log line records it. An org whose
 * access cannot be read is logged and left for the next run.
 * Rows are locked with SKIP LOCKED, so two runs at once never send the same row twice, and each email
 * carries an idempotency key built from its row ids.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import {
  emailDue,
  renderNotificationEmail,
  resendReady,
  sendWithResend,
  type EmailFrequency,
  type SendResult,
} from '@kitstak/mail';
import { renderContent, type RenderedEmail } from '@kitstak/mail/layout';
import { hasReadNotifications, settledNotifications } from '@kitstak/notifications';
import { describeNotification, notificationHref } from '@/features/notifications/describe';
import { db, type Executor } from '@/server/db';
import { appUrl } from '@/server/env';
import { orgCrmAccess } from '@/server/entitlements';
import { logger } from '@/server/logger';
import { defaultChannels, EVENT_FOR_KIND, type ProfilePrefs } from './admin-contracts';
import { readOrgMetadata } from './admin-org';
import { profileFor } from './admin-policy';
import type { NotificationDto, NotificationKind } from './contracts/dto';

const RECIPIENTS_PER_RUN = 50;
const ROWS_PER_EMAIL = 100;
/** Resend allows a few sends a second. Billing mail uses the same gap. */
const SEND_GAP_MS = 550;

export interface EmailRunResult {
  readonly sent: number;
  readonly failed: number;
  readonly handled: number;
  /** Set when the run stopped early: mail is not set up, or Resend refused the key or sender. */
  readonly stopped?: string;
}

export interface DeliverOptions {
  readonly now?: Date;
  readonly send?: (message: Parameters<typeof sendWithResend>[0]) => Promise<SendResult>;
  /** For tests. Default: `resendReady()`. */
  readonly ready?: boolean;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type PendingRow = {
  readonly id: string;
  readonly kind: string;
  readonly board_id: string | null;
  readonly board_name: string | null;
  readonly item_id: string | null;
  readonly item_name: string | null;
  readonly update_id: string | null;
  readonly actor_id: string | null;
  readonly actor_name: string | null;
  readonly payload: Record<string, unknown> | null;
  /** Read in the inbox, so no longer news. */
  readonly read: boolean;
  readonly created_at: Date;
};

type Person = {
  readonly email: string | null;
  readonly name: string | null;
  readonly timezone: string | null;
  readonly org_name: string;
  readonly org_slug: string;
  readonly member: boolean;
  readonly active: boolean;
  readonly last_sent: Date | null;
};

/** True when this person's settings email this kind. */
export function emailsKind(prefs: ProfilePrefs, kind: string): boolean {
  const event = EVENT_FOR_KIND[kind];
  if (!event) return false;
  return (prefs.notifications[event] ?? defaultChannels(event)).email;
}

/** The email a "Send email" automation asked for, carried on its notification row. */
export interface AutomationEmail {
  readonly subject: string;
  readonly body: string;
}

export function automationEmailOf(row: Pick<PendingRow, 'kind' | 'payload'>): AutomationEmail | null {
  if (row.kind !== 'automation') return null;
  const email = row.payload?.email as { subject?: unknown; body?: unknown } | undefined;
  if (!email || typeof email.subject !== 'string' || typeof email.body !== 'string') return null;
  return { subject: email.subject, body: email.body };
}

/**
 * Splits locked rows into the ones for the digest (`send`), the "Send email" automation emails that
 * go out at once (`direct`), and the ones to set aside. A direct email was asked for by the
 * recipe, so it ignores the digest timing and the per event Email switch, but still respects
 * "Never email me" and goes only to active members. Pure, for tests.
 */
export function sortRows(
  rows: readonly PendingRow[],
  person: Pick<Person, 'email' | 'member' | 'active'>,
  prefs: ProfilePrefs,
): { send: PendingRow[]; direct: PendingRow[]; settle: PendingRow[] } {
  const allowed = Boolean(person.email) && person.member && person.active && prefs.emailDigest !== 'off';
  if (!allowed) return { send: [], direct: [], settle: [...rows] };
  const send: PendingRow[] = [];
  const direct: PendingRow[] = [];
  const settle: PendingRow[] = [];
  for (const row of rows) {
    if (automationEmailOf(row)) direct.push(row);
    else if (row.read || !emailsKind(prefs, row.kind)) settle.push(row);
    else send.push(row);
  }
  return { send, direct, settle };
}

/** One "Send email" automation email: the recipe's subject and body, and a button to the item. */
export function renderAutomationEmail(input: {
  readonly email: AutomationEmail;
  readonly orgName: string;
  readonly boardName: string | null;
  readonly itemName: string | null;
  readonly url: string | null;
}): RenderedEmail {
  const subject = input.email.subject.slice(0, 200);
  const paragraphs = input.email.body
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  const where = input.boardName ? `the ${input.boardName} board` : 'a board';
  return renderContent({
    subject,
    preheader: paragraphs[0] ?? subject,
    heading: subject,
    blocks: paragraphs.map((text) => ({ kind: 'text' as const, text })),
    button: input.url
      ? { label: input.itemName ? `Open ${input.itemName}` : 'Open it', url: input.url }
      : null,
    footer: `An automation on ${where} in ${input.orgName} KitStak CRM sent you this email.`,
    style: { tone: 'notice', eyebrow: 'Automation', area: 'CRM' },
  });
}

function toDto(row: PendingRow): NotificationDto {
  return {
    id: row.id,
    kind: row.kind as NotificationKind,
    actor: row.actor_id
      ? { id: row.actor_id, name: row.actor_name ?? 'Someone', email: '', image: null, title: null }
      : null,
    boardId: row.board_id,
    boardName: row.board_name,
    itemId: row.item_id,
    itemName: row.item_name,
    updateId: row.update_id,
    payload: row.payload ?? {},
    readAt: null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/** One email line per notification, in the same words as the inbox. */
export function lineFor(row: PendingRow, base: string, orgSlug: string) {
  const entry = toDto(row);
  const description = describeNotification(entry);
  const href = notificationHref(orgSlug, entry);
  return { title: description.label, detail: description.preview, url: href ? `${base}${href}` : null };
}

async function markHandled(executor: Executor, ids: readonly string[], emailed: boolean): Promise<void> {
  if (ids.length === 0) return;
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await executor.execute(sql`
    update crm.notifications
    set email_handled_at = now()${emailed ? sql`, emailed_at = now()` : sql``}
    where id in (${list})`);
}

export async function deliverNotificationEmails(options: DeliverOptions = {}): Promise<EmailRunResult> {
  if (!(options.ready ?? resendReady()))
    return { sent: 0, failed: 0, handled: 0, stopped: 'Email is not set up (RESEND_API_KEY, EMAIL_FROM).' };
  const now = options.now ?? new Date();
  const send = options.send ?? ((message) => sendWithResend(message));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const base = appUrl();

  const recipients = await db.execute<{ org_id: string; user_id: string }>(sql`
    select distinct org_id::text as org_id, user_id::text as user_id
    from crm.notifications
    where email_handled_at is null
    limit ${RECIPIENTS_PER_RUN}`);

  const prefsByOrg = new Map<string, Awaited<ReturnType<typeof readOrgMetadata>>>();
  // true: email (full access); false: view only or not in the plan; null: the access read failed,
  // so skip and retry next run.
  const crmOpenByOrg = new Map<string, boolean | null>();
  let sent = 0;
  let failed = 0;
  let handled = 0;
  let stopped: string | undefined;
  for (const { org_id: orgId, user_id: userId } of recipients.rows) {
    if (stopped) break;
    if (!crmOpenByOrg.has(orgId)) {
      const access = await orgCrmAccess(orgId).catch((error: unknown) => {
        logger.error('notifications.email_access_read_failed', { orgId, error });
        return null;
      });
      if (access !== null && access !== 'full') logger.info('notifications.email_held', { orgId, access });
      crmOpenByOrg.set(orgId, access === null ? null : access === 'full');
    }
    const crmOpen = crmOpenByOrg.get(orgId);
    // A failed read skips the org this run and leaves its rows waiting, so one org never stops the rest.
    if (crmOpen === null) continue;
    if (!crmOpen) {
      // The CRM is view only or not in this org's plan: nothing is emailed (LC-2). The rows are
      // marked handled so they stop taking a place in every run; they stay in the inbox.
      const skipped = await db.execute(sql`
        update crm.notifications set email_handled_at = now()
        where org_id = ${orgId} and user_id = ${userId} and email_handled_at is null`);
      handled += skipped.rowCount ?? 0;
      continue;
    }
    if (!prefsByOrg.has(orgId)) prefsByOrg.set(orgId, await readOrgMetadata(db, orgId));
    const prefs = profileFor(prefsByOrg.get(orgId)!, userId);
    const outcome = await db.transaction(async (tx) => {
      // Automation emails first, so a backlog waiting for a weekly digest never holds them up.
      const locked = await tx.execute<Omit<PendingRow, 'read'>>(sql`
        select n.id::text as id, n.kind::text as kind, n.board_id::text as board_id, b.name as board_name,
          n.item_id::text as item_id, i.name as item_name, n.update_id::text as update_id,
          n.actor_id::text as actor_id, a.name as actor_name, n.payload, n.created_at
        from crm.notifications n
        left join crm.boards b on b.id = n.board_id
        left join crm.items i on i.id = n.item_id
        left join core."user" a on a.id = n.actor_id
        where n.org_id = ${orgId} and n.user_id = ${userId} and n.email_handled_at is null
        order by (n.kind = 'automation' and n.payload ? 'email') desc, n.created_at
        limit ${ROWS_PER_EMAIL}
        for update of n skip locked`);
      if (locked.rows.length === 0) return null;
      const people = await tx.execute<Person>(sql`
        select u.email, u.name, u.timezone, o.name as org_name, o.slug as org_slug,
          exists (select 1 from core.member m where m.organization_id = o.id and m.user_id = u.id and lower(m.role) !~ '(^|,)[[:space:]]*deactivated:') as member,
          (exists (select 1 from core.session s where s.user_id = u.id)
            or exists (select 1 from crm.notifications r where r.user_id = u.id and (r.read_at is not null or r.emailed_at is not null))) as active,
          (select max(x.emailed_at) from crm.notifications x
            where x.org_id = o.id and x.user_id = u.id and not (x.payload ? 'email')) as last_sent
        from core."user" u, core.organization o
        where u.id = ${userId} and o.id = ${orgId}`);
      const person = people.rows[0];
      if (!person) {
        await markHandled(
          tx,
          locked.rows.map((row) => row.id),
          false,
        );
        return { handled: locked.rows.length, sent: 0 } as const;
      }
      const inbox = { orgId, app: 'crm', userId } as const;
      const active = person.active || (await hasReadNotifications(tx, inbox));
      const read = await settledNotifications(
        tx,
        inbox,
        locked.rows.map((row) => row.id),
      );
      const {
        send: toSend,
        direct,
        settle,
      } = sortRows(
        locked.rows.map((row) => ({ ...row, read: read.has(row.id) })),
        { ...person, active },
        prefs,
      );
      await markHandled(
        tx,
        settle.map((row) => row.id),
        false,
      );
      // "Send email" automations go out one by one, at once.
      let directSent = 0;
      let directHandled = 0;
      for (const row of direct) {
        const entry = toDto(row);
        const href = notificationHref(person.org_slug, entry);
        const message = renderAutomationEmail({
          email: automationEmailOf(row)!,
          orgName: person.org_name,
          boardName: row.board_name,
          itemName: row.item_name,
          url: href ? `${base}${href}` : null,
        });
        const result = await send({
          to: person.email ?? '',
          audience: 'team',
          subject: message.subject,
          html: message.html,
          text: message.text,
          dedupeKey: `crm-automation-email:${row.id}`,
        });
        if (result.ok) {
          await markHandled(tx, [row.id], true);
          directSent += 1;
          directHandled += 1;
          await sleep(SEND_GAP_MS);
          continue;
        }
        if (result.kind === 'fatal') {
          await markHandled(tx, [row.id], false);
          directHandled += 1;
        }
        console.warn('[crm] automation email failed', result.kind, result.error);
        if (result.kind === 'config')
          return {
            handled: settle.length + directHandled,
            sent: directSent,
            failed: true,
            config: result.error,
          } as const;
      }
      const early = { handled: settle.length + directHandled, sent: directSent } as const;
      if (toSend.length === 0) return early;
      const frequency: EmailFrequency = prefs.emailDigest;
      const lastSent = person.last_sent ? new Date(person.last_sent) : null;
      const due = emailDue({
        frequency,
        now,
        lastSentAt: lastSent,
        timeZone: person.timezone,
        quietHours: prefs.quietHours,
      });
      if (!due) return early;

      const email = renderNotificationEmail({
        app: 'CRM',
        recipientName: person.name,
        orgName: person.org_name,
        lines: toSend.map((row) => lineFor(row, base, person.org_slug)),
        inboxUrl: `${base}/${person.org_slug}/inbox`,
        settingsUrl: `${base}/${person.org_slug}/settings/profile?tab=notifications`,
        frequency,
      });
      const ids = toSend.map((row) => row.id);
      const result = await send({
        to: person.email ?? '',
        audience: 'team',
        subject: email.subject,
        html: email.html,
        text: email.text,
        dedupeKey: `crm-notifications:${userId}:${[...ids].sort().join(',')}`,
      });
      if (result.ok) {
        await markHandled(tx, ids, true);
        return { handled: early.handled + ids.length, sent: directSent + 1, digest: true } as const;
      }
      // A bad address or message never works: set it aside. Retry and setup errors wait for the next run.
      if (result.kind === 'fatal') await markHandled(tx, ids, false);
      console.warn('[crm] notification email failed', result.kind, result.error);
      return {
        handled: early.handled + (result.kind === 'fatal' ? ids.length : 0),
        sent: directSent,
        failed: true,
        config: result.kind === 'config' ? result.error : undefined,
      } as const;
    });
    if (!outcome) continue;
    handled += outcome.handled;
    sent += outcome.sent;
    if ('digest' in outcome) await sleep(SEND_GAP_MS);
    if ('failed' in outcome) {
      failed += 1;
      if (outcome.config) stopped = outcome.config;
    }
  }
  return { sent, failed, handled, ...(stopped ? { stopped } : {}) };
}
