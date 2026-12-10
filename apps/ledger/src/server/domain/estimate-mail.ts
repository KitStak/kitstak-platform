/**
 * Delivers a queued estimate email after commit, like the invoice email (invoice-email.ts): the PDF
 * is made from stored rows and sent through `@kitstak/mail`. Local dev keeps it in the outbox. Never
 * throws for a mail problem: the row keeps the outcome, and the cron tick tries a queued one again.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { resolveEmailProvider, resendReady, sendWithResend } from '@kitstak/mail';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { renderInvoicePdf } from '@/server/pdf/invoice';
import { renderEstimateEmail } from '@/server/mail/estimate-email';
import type { EmailAttachmentMeta } from '@/server/db/schema/receivables';
import { appOrigin, filesForEmail } from './invoice-email';
import { estimateFileName, readEstimateDocument } from './estimate-document';
import { issueEstimateLink, publicEstimatePath } from './estimate-links';
import type { DomainContext } from './_shared';

const MAX_ATTEMPTS = 8;
const ALREADY_TAKEN = /^Resend answered 409[.]/;

export const deliverEstimateEmail = scoped(async function deliverEstimateEmail(
  ctx: DomainContext,
  emailId: string,
  token: string | null = null,
): Promise<'sent' | 'queued' | 'failed' | null> {
  const found = await db.execute<{
    entity_id: string;
    dedupe_key: string;
    status: string;
    to: string[];
    attempts: number;
    message: string | null;
  }>(
    sql`select entity_id, dedupe_key, status, "to", attempts, message from ledger.emails where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid and kind = 'estimate'`,
  );
  const email = found.rows[0];
  if (!email || email.status !== 'queued') return null;
  const provider = resolveEmailProvider();
  if (provider === 'none' || (provider === 'resend' && !resendReady())) return null;
  const doc = await readEstimateDocument(ctx, email.entity_id);
  const bytes = await renderInvoicePdf(doc);
  const extra = await filesForEmail(ctx, doc.id, 'estimate');
  const attachments: EmailAttachmentMeta[] = [
    { filename: estimateFileName(doc), contentType: 'application/pdf', sizeBytes: bytes.byteLength },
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
      `[ledger] outbox: kept estimate email ${emailId} (${email.to.length} recipient(s), ${attachments[0]!.filename}). No mail left this machine.`,
    );
    return 'queued';
  }
  const linkToken = token ?? (await db.transaction((tx) => issueEstimateLink(tx, ctx, doc.id)));
  const rendered = renderEstimateEmail(
    {
      number: doc.number ?? 'draft',
      shopName: doc.shop.name,
      customerName: doc.customer.billingContactName || doc.customer.name,
      totalCents: doc.totalCents,
      expiresOn: doc.expiresOn,
      currency: doc.currency,
      message: email.message,
    },
    `${appOrigin()}${publicEstimatePath(linkToken)}`,
  );
  let error: string | null = null;
  let fatal = false;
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
    else if (!ALREADY_TAKEN.test(sent.error)) {
      error = sent.error;
      fatal = fatal || sent.kind === 'fatal';
      if (sent.kind === 'config') break;
    }
  }
  const status = error ? (fatal || email.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'queued') : 'sent';
  await db.execute(
    sql`update ledger.emails set provider = 'resend', status = ${status}, error = ${error}, provider_id = ${providerId}, attachments = ${JSON.stringify(attachments)}::jsonb,
               attempts = attempts + 1, sent_at = case when ${status}::text = 'sent' then now() else sent_at end, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
  );
  if (error) console.error(`[ledger] estimate email ${emailId} not sent: ${error}`);
  return status;
});

/** For the cron tick: estimate emails still queued for Resend, oldest first, tried once more each. */
export const deliverQueuedEstimateEmails = scoped(async function deliverQueuedEstimateEmails(
  ctx: DomainContext,
): Promise<number> {
  const queued = await db.execute<{ id: string }>(
    sql`select id from ledger.emails where org_id = ${ctx.orgId}::uuid and kind = 'estimate' and status = 'queued' and coalesce(provider, '') <> 'outbox'
           and created_at < now() - interval '1 minute' order by created_at limit 20`,
  );
  for (const row of queued.rows) {
    try {
      await deliverEstimateEmail(ctx, row.id);
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 400);
      console.error('[ledger] estimate email could not be made', {
        orgId: ctx.orgId,
        emailId: row.id,
        error: message,
      });
      await db.execute(
        sql`update ledger.emails set attempts = attempts + 1, error = ${message}, status = case when attempts + 1 >= ${MAX_ATTEMPTS}::int then 'failed' else 'queued' end, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${row.id}::uuid and status = 'queued'`,
      );
    }
  }
  return queued.rows.length;
});
