/**
 * Invoice email (docs/ledger/SPEC.md 4.5.8, 5.3 `ledger.emails`). Sending is two steps:
 *   1. `queueInvoiceEmail` writes the `ledger.emails` row inside the send transaction, with
 *      `dedupeKey = invoice:<id>:send:<n>`, so the email exists exactly when the send does.
 *   2. `deliverInvoiceEmail` runs after commit (`after()` in the action, or the cron tick): it makes
 *      the PDF from stored rows, attaches it, and sends through `@kitstak/mail`.
 * Local dev never lets mail leave the machine: without `RESEND_API_KEY` (or with
 * `EMAIL_PROVIDER=outbox`) `@kitstak/mail` answers `outbox`, the row stays `queued` with
 * `provider = 'outbox'` and its attachment list, and nothing is sent.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { resolveEmailProvider, resendReady, sendWithResend } from '@kitstak/mail';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { renderInvoicePdf } from '@/server/pdf/invoice';
import {
  invoiceEmailTextTemplate,
  invoiceSubject,
  renderInvoiceEmail,
  type InvoiceEmailFacts,
} from '@/server/mail/invoice-email';
import type { EmailAttachmentMeta } from '@/server/db/schema/receivables';
import { documentFileName, readInvoiceDocument, type InvoiceDocument } from './invoice-document';
import { issuePublicLink, publicInvoicePath } from './public-links';
import type { DomainContext } from './_shared';

/** The absolute origin of this app, for links in email. */
export function appOrigin(): string {
  const raw =
    process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.BETTER_AUTH_URL?.trim() || 'http://localhost:3700';
  return raw.replace(/\/+$/, '');
}

export function factsOf(doc: InvoiceDocument): InvoiceEmailFacts {
  return {
    kind: doc.kind,
    number: doc.number ?? 'draft',
    shopName: doc.shop.name,
    // Mail goes out now, so it greets the customer's contact of today; the PDF keeps the paper's header.
    customerName: doc.customer.current.billingContactName || doc.customer.current.name,
    totalCents: doc.totalCents,
    balanceCents: doc.balanceCents,
    dueDate: doc.dueDate,
    currency: doc.currency,
    remitText: doc.shop.remitText,
  };
}

/** A `text[]` from a list, one parameter per entry (Drizzle spreads a plain array). */
export function textArray(values: readonly string[]): SQL {
  return values.length === 0
    ? sql`'{}'::text[]`
    : sql`ARRAY[${sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      )}]::text[]`;
}

/** Writes the queued email row for one send inside `tx`. `sendNo` is the send count after this send. */
export interface EmailWords {
  readonly subject: string | null;
  readonly message: string | null;
}

export const queueInvoiceEmail = scoped(async function queueInvoiceEmail(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
  sendNo: number,
  words: EmailWords | null = null,
): Promise<string> {
  const doc = await readInvoiceDocument(ctx, invoiceId, tx);
  const facts: InvoiceEmailFacts = {
    ...factsOf(doc),
    subject: words?.subject ?? null,
    message: words?.message ?? null,
  };
  const result = await tx.execute<{ id: string }>(
    sql`insert into ledger.emails (org_id, kind, "to", subject, entity_type, entity_id, dedupe_key, status, body_text, message)
        values (${ctx.orgId}::uuid, 'invoice', ${textArray(doc.customer.billingEmails)},
                ${invoiceSubject(facts)}, ${doc.kind}, ${invoiceId}::uuid, ${`invoice:${invoiceId}:send:${sendNo}`}, 'queued', ${invoiceEmailTextTemplate(facts)}, ${facts.message ?? null})
        on conflict (org_id, dedupe_key) do update set updated_at = now()
        returning id`,
  );
  return result.rows[0]!.id;
}, 1);

/** Files on the invoice ticked "Send with the email", kept in the database. Bigger sets stay off the email. */
const MAX_EXTRA_BYTES = 10 * 1024 * 1024;

export const filesForEmail = scoped(async function filesForEmail(
  ctx: DomainContext,
  invoiceId: string,
  entityType: 'invoice' | 'estimate' = 'invoice',
): Promise<readonly { name: string; contentType: string; content: Uint8Array }[]> {
  const found = await db.execute<{ name: string; content_type: string; data: Buffer | null }>(
    sql`select name, content_type, data from ledger.attachments
         where org_id = ${ctx.orgId}::uuid and entity_type = ${entityType} and entity_id = ${invoiceId}::uuid and send_with_email and storage = 'db' and data is not null
         order by created_at`,
  );
  const files: { name: string; contentType: string; content: Uint8Array }[] = [];
  let total = 0;
  for (const row of found.rows) {
    if (!row.data) continue;
    total += row.data.byteLength;
    if (total > MAX_EXTRA_BYTES) break;
    files.push({ name: row.name, contentType: row.content_type, content: new Uint8Array(row.data) });
  }
  return files;
});

const MAX_ATTEMPTS = 8;
const RETRY_BATCH = 20;
const ALREADY_TAKEN = /^Resend answered 409[.]/;

export interface DeliveryResult {
  readonly emailId: string;
  readonly status: 'sent' | 'queued' | 'failed';
  readonly provider: 'resend' | 'outbox';
  readonly attachments: readonly EmailAttachmentMeta[];
  /** The key, the sender or the rate is the problem, so every other email would be refused too. */
  readonly setupProblem?: boolean;
}

type EmailRow = {
  id: string;
  entity_id: string;
  dedupe_key: string;
  status: string;
  to: string[];
  attempts: number;
  subject: string;
  message: string | null;
};

/**
 * Makes the PDF, attaches it and sends one queued email. `token` is the view link made with the
 * send; a retry from the tick has none, so it makes a fresh link. Never throws for a mail problem:
 * the row keeps the outcome.
 */
export const deliverInvoiceEmail = scoped(async function deliverInvoiceEmail(
  ctx: DomainContext,
  emailId: string,
  token: string | null = null,
): Promise<DeliveryResult | null> {
  const found = await db.execute<EmailRow>(
    sql`select id, entity_id, dedupe_key, status, "to", attempts, subject, message from ledger.emails where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid and kind = 'invoice'`,
  );
  const email = found.rows[0];
  if (!email || email.status !== 'queued') return null;
  const provider = resolveEmailProvider();
  // Production with no mail key or sender yet: the row waits, untouched, for the setup to be done.
  if (provider === 'none' || (provider === 'resend' && !resendReady())) return null;
  const doc = await readInvoiceDocument(ctx, email.entity_id);
  if (doc.status === 'void') {
    await db.execute(
      sql`update ledger.emails set status = 'failed', error = 'Not sent: it was voided first.', updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
    );
    return { emailId, status: 'failed', provider, attachments: [] };
  }
  const bytes = await renderInvoicePdf(doc);
  const extra = await filesForEmail(ctx, doc.id);
  const attachments: EmailAttachmentMeta[] = [
    { filename: documentFileName(doc), contentType: 'application/pdf', sizeBytes: bytes.byteLength },
    ...extra.map((file) => ({
      filename: file.name,
      contentType: file.contentType,
      sizeBytes: file.content.byteLength,
    })),
  ];

  if (provider === 'outbox') {
    await db.execute(
      sql`update ledger.emails set provider = 'outbox', attachments = ${JSON.stringify(attachments)}::jsonb, attempts = attempts + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
    );
    console.info(
      `[ledger] outbox: kept email ${emailId} (${email.to.length} recipient(s), ${attachments[0]!.filename}, ${bytes.byteLength} bytes). No mail left this machine.`,
    );
    return { emailId, status: 'queued', provider, attachments };
  }

  const linkToken = token ?? (await db.transaction((tx) => issuePublicLink(tx, ctx, doc.id)));
  // The subject kept on the row is the one the send chose (a recurring template's own words, or the usual one).
  const rendered = renderInvoiceEmail(
    { ...factsOf(doc), subject: email.subject, message: email.message },
    `${appOrigin()}${publicInvoicePath(linkToken)}`,
  );
  let error: string | null = null;
  let fatal = false;
  let setupProblem = false;
  let counts = false;
  let providerId: string | null = null;
  for (const to of email.to) {
    const sent = await sendWithResend({
      to,
      audience: 'customer',
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      dedupeKey: `${email.dedupe_key}:${to.toLowerCase()}`,
      attachments: [
        { filename: attachments[0]!.filename, contentType: 'application/pdf', content: bytes },
        ...extra.map((file) => ({
          filename: file.name,
          contentType: file.contentType,
          content: file.content,
        })),
      ],
    });
    if (sent.ok) providerId ??= sent.messageId;
    // 409: Resend already took this send to this person (the key was used). A retry after a part
    // delivery lands here for everyone who got it, so it counts as sent, never as a second email.
    else if (!ALREADY_TAKEN.test(sent.error)) {
      error = sent.error;
      fatal = fatal || sent.kind === 'fatal';
      counts = counts || sent.kind !== 'config';
      if (sent.kind === 'config') {
        setupProblem = true;
        break;
      }
    }
  }
  const status = error
    ? fatal || (counts && email.attempts + 1 >= MAX_ATTEMPTS)
      ? 'failed'
      : 'queued'
    : 'sent';
  await db.execute(
    sql`update ledger.emails set provider = 'resend', status = ${status}, error = ${error}, provider_id = ${providerId}, attachments = ${JSON.stringify(attachments)}::jsonb,
               attempts = attempts + ${counts || !error ? 1 : 0}, sent_at = case when ${status}::text = 'sent' then now() else sent_at end, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
  );
  if (error) console.error(`[ledger] invoice email ${emailId} not sent: ${error}`);
  return { emailId, status, provider, attachments, setupProblem };
});

/** For the cron tick: invoice emails still queued for Resend in one workspace (oldest first). */
export const queuedInvoiceEmails = scoped(async function queuedInvoiceEmails(
  ctx: DomainContext,
  limit = RETRY_BATCH,
): Promise<string[]> {
  const result = await db.execute<{ id: string }>(
    sql`select id from ledger.emails where org_id = ${ctx.orgId}::uuid and kind = 'invoice' and status = 'queued' and coalesce(provider, '') <> 'outbox'
           and created_at < now() - interval '1 minute' order by created_at limit ${limit}`,
  );
  return result.rows.map((row) => row.id);
});

/**
 * The retry step of the tick for one workspace. One email that cannot be made (a document that is
 * gone, text the PDF refuses) uses one of its own tries and never stops the ones after it.
 */
export const deliverQueuedInvoiceEmails = scoped(async function deliverQueuedInvoiceEmails(
  ctx: DomainContext,
): Promise<{ readonly tried: number; readonly failures: number }> {
  let tried = 0;
  let failures = 0;
  for (const emailId of await queuedInvoiceEmails(ctx)) {
    tried += 1;
    try {
      const result = await deliverInvoiceEmail(ctx, emailId);
      if (result?.setupProblem) break;
    } catch (error) {
      failures += 1;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 400);
      console.error('[ledger] invoice email could not be made', {
        orgId: ctx.orgId,
        emailId,
        error: message,
      });
      await db.execute(
        sql`update ledger.emails set attempts = attempts + 1, error = ${message}, status = case when attempts + 1 >= ${MAX_ATTEMPTS}::int then 'failed' else 'queued' end, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid and status = 'queued'`,
      );
    }
  }
  return { tried, failures };
});
