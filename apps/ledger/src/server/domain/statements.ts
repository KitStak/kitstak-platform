/**
 * Customer statements (docs/ledger/SPEC.md 4.13, 6): every open invoice and credit of one customer
 * as of a date, with the aging summary, as a PDF and as an email with the PDF attached. The numbers
 * are the aging's own (src/lib/calc/aging.ts), so a statement always agrees with Collections.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { resolveEmailProvider, resendReady, sendWithResend } from '@kitstak/mail';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid, notFound } from '@/server/errors';
import { AGING_BUCKETS, type AgingBucket } from '@/lib/calc/aging';
import { isIsoDate } from '@/lib/dates';
import { renderStatementEmail, statementSubject } from '@/server/mail/collections-email';
import { renderStatementPdf } from '@/server/pdf/statement';
import type { PostalAddress } from './customers';
import { requireRight } from './access';
import { logActivity } from './activity';
import { agingAsOf } from './aging-reads';
import { textArray } from './invoice-email';
import { orgToday } from './invoices';
import { isUuid, type DomainContext } from './_shared';

export interface StatementDocument {
  readonly asOf: string;
  readonly currency: string;
  readonly shop: {
    readonly name: string;
    readonly address: PostalAddress | null;
    readonly remitText: string | null;
    readonly footer: boolean;
  };
  readonly customer: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly contactName: string | null;
    readonly address: PostalAddress | null;
    readonly emails: readonly string[];
  };
  readonly invoices: readonly {
    readonly number: string;
    readonly issueDate: string;
    readonly dueDate: string | null;
    readonly daysPastDue: number;
    readonly balanceCents: string;
    readonly disputedCents: string;
  }[];
  readonly credits: readonly { readonly label: string; readonly date: string; readonly leftCents: string }[];
  readonly buckets: Readonly<Record<AgingBucket, string>>;
  readonly openCents: string;
  readonly creditsCents: string;
  readonly totalCents: string;
  readonly pastDueCents: string;
}

/** The statement of one customer as of a date (today when left out). */
export const customerStatement = scoped(async function customerStatement(
  ctx: DomainContext,
  customerId: string,
  asOf?: string | null,
): Promise<StatementDocument> {
  await requireRight(ctx, 'money:read');
  if (!isUuid(customerId)) throw notFound('That customer');
  const date = asOf ?? (await orgToday(ctx));
  if (!isIsoDate(date)) throw invalid('Pick the statement date again.', { asOf: 'Not a date.' });
  const facts = await db.execute<{
    code: string;
    name: string;
    contact: string | null;
    address: PostalAddress | null;
    emails: string[] | null;
    shop: string | null;
    org: string;
    shop_address: PostalAddress | null;
    remit: string | null;
    footer: boolean;
    currency: string;
  }>(
    sql`select c.code, c.name, p.billing_contact_name as contact, p.billing_address as address, p.billing_emails as emails,
               s.company_name as shop, o.name as org, s.company_address as shop_address, s.remit_text as remit, s.pdf_footer_enabled as footer, s.currency
          from core.customers c join core.organization o on o.id = c.org_id join ledger.settings s on s.org_id = c.org_id
          left join ledger.customer_profiles p on p.org_id = c.org_id and p.customer_id = c.id
         where c.org_id = ${ctx.orgId}::uuid and c.id = ${customerId}::uuid`,
  );
  const fact = facts.rows[0];
  if (!fact) throw notFound('That customer');
  const aging = await agingAsOf(ctx, date, customerId);
  const row = aging.customers[0];
  const zero = Object.fromEntries(AGING_BUCKETS.map((bucket) => [bucket, '0'])) as Record<
    AgingBucket,
    string
  >;
  return {
    asOf: date,
    currency: fact.currency,
    shop: {
      name: fact.shop?.trim() || fact.org,
      address: fact.shop_address,
      remitText: fact.remit,
      footer: fact.footer,
    },
    customer: {
      id: customerId,
      code: fact.code,
      name: fact.name,
      contactName: fact.contact,
      address: fact.address,
      emails: fact.emails ?? [],
    },
    invoices: (row?.invoices ?? [])
      .slice()
      .sort((a, b) => (a.dueDate ?? a.issueDate).localeCompare(b.dueDate ?? b.issueDate))
      .map((invoice) => ({
        number: invoice.number ?? '',
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        daysPastDue: invoice.daysPastDue,
        balanceCents: invoice.balanceCents.toString(),
        disputedCents: invoice.disputedCents.toString(),
      })),
    credits: (row?.credits ?? []).map((credit) => ({
      label:
        `${credit.kind === 'credit_note' ? 'Credit note' : 'Payment not applied yet'} ${credit.number ?? ''}`.trim(),
      date: credit.date,
      leftCents: credit.leftCents.toString(),
    })),
    buckets: row
      ? (Object.fromEntries(
          AGING_BUCKETS.map((bucket) => [bucket, row.buckets[bucket].toString()]),
        ) as Record<AgingBucket, string>)
      : zero,
    openCents: (row?.openCents ?? BigInt(0)).toString(),
    creditsCents: (row?.creditsCents ?? BigInt(0)).toString(),
    totalCents: (row?.totalCents ?? BigInt(0)).toString(),
    pastDueCents: (row?.pastDueCents ?? BigInt(0)).toString(),
  };
});

export function statementFileName(doc: Pick<StatementDocument, 'customer' | 'asOf'>): string {
  return `Statement-${doc.customer.code.replace(/[^A-Za-z0-9._-]+/g, '-') || 'customer'}-${doc.asOf}.pdf`;
}

/**
 * Emails the statement to the customer's invoice emails with the PDF attached. The email row is
 * written first (dedupe key per customer and day, so a double click sends one), then sent. Local
 * dev keeps it in the outbox.
 */
export const emailStatement = scoped(async function emailStatement(
  ctx: DomainContext,
  customerId: string,
  asOf?: string | null,
): Promise<{
  readonly emailId: string;
  readonly status: 'sent' | 'queued' | 'failed';
  readonly to: readonly string[];
}> {
  await requireRight(ctx, 'collections:manage');
  const doc = await customerStatement(ctx, customerId, asOf);
  if (doc.customer.emails.length === 0)
    throw invalid(`${doc.customer.name} has no invoice email yet. Add one on the customer first.`);
  const bytes = await renderStatementPdf(doc);
  const file = statementFileName(doc);
  const rendered = renderStatementEmail({
    shopName: doc.shop.name,
    customerName: doc.customer.contactName || doc.customer.name,
    asOf: doc.asOf,
    openCents: doc.totalCents,
    pastDueCents: doc.pastDueCents,
    currency: doc.currency,
    remitText: doc.shop.remitText,
  });
  const today = await orgToday(ctx);
  const attachments = JSON.stringify([
    { filename: file, contentType: 'application/pdf', sizeBytes: bytes.byteLength },
  ]);
  const emailId = await db.transaction(async (tx) => {
    const inserted = await tx.execute<{ id: string }>(
      sql`insert into ledger.emails (org_id, kind, "to", subject, entity_type, entity_id, dedupe_key, status, body_text, attachments)
          values (${ctx.orgId}::uuid, 'statement', ${textArray(doc.customer.emails)}, ${statementSubject({ shopName: doc.shop.name, asOf: doc.asOf })}, 'customer', ${customerId}::uuid,
                  ${`statement:${customerId}:${today}:${doc.asOf}`}, 'queued', ${rendered.text}, ${attachments}::jsonb)
          on conflict (org_id, dedupe_key) do update set updated_at = now() returning id`,
    );
    const id = inserted.rows[0]!.id;
    await logActivity(tx, ctx, {
      verb: 'statement.sent',
      entityType: 'customer',
      entityId: customerId,
      after: { emailId: id, to: doc.customer.emails, asOf: doc.asOf, totalCents: doc.totalCents },
    });
    return id;
  });
  const provider = resolveEmailProvider();
  if (provider === 'outbox' || provider === 'none' || (provider === 'resend' && !resendReady())) {
    await db.execute(
      sql`update ledger.emails set provider = ${provider === 'outbox' ? 'outbox' : null}, attempts = attempts + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid and status = 'queued'`,
    );
    return { emailId, status: 'queued', to: doc.customer.emails };
  }
  let error: string | null = null;
  let providerId: string | null = null;
  for (const to of doc.customer.emails) {
    const sent = await sendWithResend({
      to,
      audience: 'customer',
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      dedupeKey: `statement:${customerId}:${today}:${doc.asOf}:${to.toLowerCase()}`,
      attachments: [{ filename: file, contentType: 'application/pdf', content: bytes }],
    });
    if (sent.ok) providerId ??= sent.messageId;
    else if (!/^Resend answered 409[.]/.test(sent.error)) error = sent.error;
  }
  const status = error ? 'failed' : 'sent';
  await db.execute(
    sql`update ledger.emails set provider = 'resend', status = ${status}, error = ${error}, provider_id = ${providerId}, attempts = attempts + 1,
               sent_at = case when ${status}::text = 'sent' then now() else sent_at end, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${emailId}::uuid`,
  );
  return { emailId, status, to: doc.customer.emails };
});

/** The customers a statement can be made for (the report's picker). */
export const statementCustomers = scoped(async function statementCustomers(
  ctx: DomainContext,
): Promise<readonly { readonly id: string; readonly name: string }[]> {
  await requireRight(ctx, 'money:read');
  const result = await db.execute<{ id: string; name: string }>(
    sql`select id, name from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null order by lower(name)`,
  );
  return result.rows;
});
