/**
 * Phase 2, the edges (docs/ledger/SPEC.md 4.5.8, 4.5.9, 14), on the real database with the guard on:
 *   - the email goes out with the PDF attached and a link; a part delivery is retried without a
 *     second email to anyone; production with no mail key leaves the row waiting;
 *   - the public routes answer with no session, with noindex and no referrer, and show nothing internal;
 *   - one broken recurring template never stops the others; a run into a closed month is counted;
 *   - another workspace never sees an invoice;
 *   - property: after random drafts, sends, edits, voids, credits and applications every entry
 *     balances, AR equals the open documents and numbers have no gap.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as publicInvoice } from '@/app/api/v1/public/invoices/[token]/route';
import { GET as publicPdf } from '@/app/api/v1/public/invoices/[token]/pdf/route';
import { dbGuardStatus } from '@/server/db/system';
import { createAccount, setAccountArchived } from '@/server/domain/chart';
import { createCustomer } from '@/server/domain/customers';
import { createTaxRate } from '@/server/domain/tax-rates';
import { createInvoiceDraft, creditInvoiceLine, type InvoiceInput } from '@/server/domain/invoices';
import { deliverInvoiceEmail, queuedInvoiceEmails } from '@/server/domain/invoice-email';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { applyCreditNote, editSentInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { getInvoiceDetail } from '@/server/domain/invoice-reads';
import { getRecurring, makeDueRecurringDrafts, saveRecurring } from '@/server/domain/recurring';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { isDomainError } from '@/server/errors';
import { addDays, todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');

describe.skipIf(!ready)('invoice delivery, public routes and properties', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let customerId: string;
  let revenue: string;
  let rateId: string;

  const input = (amount: string, taxed = false, issueDate = today): InvoiceInput => ({
    customerId,
    issueDate,
    termsId: null,
    dueDate: null,
    poNumber: null,
    memo: null,
    internalNote: 'SECRET TEAM NOTE',
    lines: [
      {
        itemId: null,
        description: 'Storage',
        quantity: '1',
        unitPrice: amount,
        accountId: revenue,
        taxRateId: taxed ? rateId : null,
        serviceDate: null,
      },
    ],
  });

  const call = (handler: typeof publicInvoice, token: string, address: string) =>
    handler(new Request('http://localhost:3700/x', { headers: { 'x-forwarded-for': address } }), {
      params: Promise.resolve({ token }),
    });

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    org = await createTestOrg('ledger-delivery');
    other = await createTestOrg('ledger-delivery-b');
    owner = await org.member('owner', 'Delivery Owner');
    await ensureLedgerSetup(org.orgId);
    await ensureLedgerSetup(other.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    [{ id: revenue }] = (await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '4100'`,
      [org.orgId],
    )) as [{ id: string }];
    const profile = {
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    };
    customerId = await createCustomer(owner, {
      ...profile,
      code: 'TWO',
      name: 'Two Inboxes',
      billingEmails: ['a@two.example', 'b@two.example'],
    });
    rateId = await createTaxRate(owner, {
      name: 'City 7.125%',
      rateMillionths: 71250,
      accountId: null,
      agency: null,
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await org?.destroy();
    await other?.destroy();
  });

  it('emails each address with the PDF attached and the link, and retries a part delivery without a second email', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test_only');
    vi.stubEnv('EMAIL_CUSTOMER_SENDS', 'on');
    vi.stubEnv('EMAIL_FROM', 'Ledger <ledger@example.test>');
    vi.stubEnv('EMAIL_PROVIDER', '');
    const bodies: {
      to: string[];
      text: string;
      attachments: { filename: string; content: string; content_type: string }[];
      key: string;
    }[] = [];
    let mode: 'part' | 'retry' = 'part';
    vi.stubGlobal('fetch', async (_url: string, init: { body: string; headers: Record<string, string> }) => {
      const body = JSON.parse(init.body);
      bodies.push({ ...body, key: init.headers['Idempotency-Key'] });
      const first = body.to[0] === 'a@two.example';
      const status = mode === 'part' ? (first ? 200 : 500) : first ? 409 : 200;
      return new Response(status === 200 ? '{"id":"msg_1"}' : '{"message":"no"}', { status });
    });
    try {
      const id = await createInvoiceDraft(owner, 'invoice', input('125.00'));
      const sent = await sendInvoice(owner, id, { email: true });
      expect(await deliverInvoiceEmail(owner, sent.emailId!, sent.token)).toMatchObject({
        status: 'queued',
        provider: 'resend',
      });
      expect(bodies).toHaveLength(2);
      expect(bodies[0]!.text).toContain(`/i/${sent.token}`);
      expect(bodies[0]!.attachments).toEqual([
        { filename: `${sent.number}.pdf`, content_type: 'application/pdf', content: expect.any(String) },
      ]);
      expect(Buffer.from(bodies[0]!.attachments[0]!.content, 'base64').subarray(0, 5).toString()).toBe(
        '%PDF-',
      );
      await org.query(`update ledger.emails set created_at = now() - interval '5 minutes' where id = $1`, [
        sent.emailId,
      ]);
      expect(await queuedInvoiceEmails(owner)).toContain(sent.emailId);
      mode = 'retry';
      expect(await deliverInvoiceEmail(owner, sent.emailId!)).toMatchObject({ status: 'sent' });
      // The same key per person on the retry, so Resend never sends a second copy.
      expect(bodies.map((body) => body.key).slice(2)).toEqual(bodies.map((body) => body.key).slice(0, 2));
      expect(await deliverInvoiceEmail(owner, sent.emailId!)).toBeNull();
      // Production with no key: nothing is sent and the row is left as it was.
      vi.stubEnv('RESEND_API_KEY', '');
      vi.stubEnv('NODE_ENV', 'production');
      const again = await createInvoiceDraft(owner, 'invoice', input('10.00'));
      const waiting = await sendInvoice(owner, again, { email: true });
      expect(await deliverInvoiceEmail(owner, waiting.emailId!, waiting.token)).toBeNull();
      expect(
        await org.query(`select status, provider, attempts from ledger.emails where id = $1`, [
          waiting.emailId,
        ]),
      ).toEqual([{ status: 'queued', provider: null, attempts: 0 }]);
      expect(bodies).toHaveLength(4);
    } finally {
      vi.unstubAllGlobals();
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('RESEND_API_KEY', '');
    }
  });

  it('serves the public JSON and PDF with no session, noindex and no referrer, and nothing internal', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', input('40.00'));
    const { token, number } = await sendInvoice(owner, id, { email: false });
    const json = await call(publicInvoice, token, '10.0.0.1');
    expect(json.status).toBe(200);
    expect(json.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(json.headers.get('referrer-policy')).toBe('no-referrer');
    const text = await json.text();
    expect(JSON.parse(text).data).toMatchObject({ number, balanceCents: '4000', status: 'sent' });
    expect(text).not.toContain('SECRET TEAM NOTE');
    expect(text).not.toContain(revenue);
    expect(text).not.toContain('a@two.example');
    const pdf = await call(publicPdf, token, '10.0.0.1');
    expect([pdf.status, pdf.headers.get('content-type'), pdf.headers.get('x-robots-tag')]).toEqual([
      200,
      'application/pdf',
      'noindex, nofollow',
    ]);
    await org.query(
      `update ledger.public_links set expires_at = now() - interval '1 second' where invoice_id = $1`,
      [id],
    );
    expect((await call(publicInvoice, token, '10.0.0.1')).status).toBe(404);
    expect((await call(publicPdf, token, '10.0.0.1')).status).toBe(404);
    let last = 0;
    for (let i = 0; i < 61; i += 1) last = (await call(publicInvoice, 'not-a-token', '10.0.0.2')).status;
    expect(last).toBe(429);
    const { metadata } = await import('@/app/i/[token]/page');
    expect(metadata).toMatchObject({ robots: { index: false, follow: false }, referrer: 'no-referrer' });
  });

  it('keeps an invoice inside its workspace', async () => {
    const stranger = await other.member('owner', 'Stranger');
    const id = await createInvoiceDraft(owner, 'invoice', input('15.00'));
    expect(await getInvoiceDetail(stranger, id)).toBeNull();
    await expect(sendInvoice(stranger, id, { email: false })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(createInvoiceDraft(stranger, 'invoice', input('1.00'))).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('a broken recurring template does not stop the others, and a run into a closed month is counted, not made', async () => {
    const extra = await createAccount(owner, {
      number: '4910',
      name: 'Short lived',
      type: 'revenue',
      subtype: 'revenue',
      parentId: null,
      description: null,
      pulseCostCategory: null,
    });
    const template = (name: string, accountId: string, startDate: string) =>
      saveRecurring(
        owner,
        null,
        {
          customerId,
          name,
          cadence: 'weekly',
          weekday: new Date(`${startDate}T00:00:00Z`).getUTCDay(),
          dayOfMonth: null,
          lastDay: false,
          monthOfQuarter: null,
          startDate,
          endDate: startDate,
          termsId: null,
          memo: null,
          lines: [
            {
              itemId: null,
              description: name,
              quantity: '1',
              unitPrice: '20.00',
              accountId,
              taxRateId: null,
              serviceDate: null,
            },
          ],
        },
        null,
      );
    const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1);
    const bad = await template('Broken', extra, addDays(today, -1));
    const good = await template('Works', revenue, today);
    const closed = await template('Closed', revenue, lastMonth);
    await setAccountArchived(owner, extra, true);
    await org.query(
      `insert into ledger.periods (org_id, period_month, status, closed_at) values ($1, date_trunc('month', $2::date)::date, 'closed', now())`,
      [org.orgId, lastMonth],
    );
    try {
      const run = await makeDueRecurringDrafts(owner, today);
      // Yesterday may itself sit in the closed month (on the 1st), where it is skipped before it can break.
      expect(run.made).toBe(1);
      expect(run.failed + run.closedMonth).toBe(2);
      expect((await getRecurring(owner, good))!.drafts).toHaveLength(1);
      expect((await getRecurring(owner, bad))!.drafts).toHaveLength(0);
      expect((await getRecurring(owner, closed))!.drafts).toHaveLength(0);
    } finally {
      await org.query(
        `update ledger.periods set status = 'open', reopened_at = now(), reopen_reason = 'test' where org_id = $1`,
        [org.orgId],
      );
    }
  });

  it('property: any sequence keeps the books whole and the numbers without a gap', async () => {
    let seed = 20261201;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const invoices: string[] = [];
    const notes: string[] = [];
    let refused = 0;
    for (let step = 0; step < 60; step += 1) {
      const amount = `${1 + random(900)}.${String(random(100)).padStart(2, '0')}`;
      const target = invoices[random(Math.max(invoices.length, 1))];
      try {
        const action = random(7);
        if (action <= 2 || !target) {
          const id = await createInvoiceDraft(owner, 'invoice', input(amount, random(2) === 0));
          await sendInvoice(owner, id, { email: false });
          invoices.push(id);
        } else if (action === 3) {
          await editSentInvoice(
            owner,
            target,
            input(amount, random(2) === 0),
            (await readInvoiceDocument(owner, target)).version,
          );
        } else if (action === 4) {
          await voidInvoice(owner, target, 'Random void');
        } else if (action === 5) {
          const line = (await readInvoiceDocument(owner, target)).lines[0]!;
          const note = await creditInvoiceLine(owner, target, line.id);
          await sendInvoice(owner, note, { email: false });
          notes.push(note);
        } else if (notes.length > 0) {
          const note = notes[random(notes.length)]!;
          const left = B((await readInvoiceDocument(owner, note)).balanceCents);
          await applyCreditNote(owner, note, target, left > B(1) ? left / B(2) : left);
        }
      } catch (error) {
        // A refusal (void twice, too much credit) is fine as long as it changes nothing.
        if (!isDomainError(error)) throw error;
        refused += 1;
      }
    }
    expect(invoices.length).toBeGreaterThan(5);
    expect(refused).toBeLessThan(50);
    const [facts] = await org.query<{
      unbalanced: number;
      ar: string;
      open: string;
      totals_off: number;
      lines_off: number;
      entry_off: number;
    }>(
      `select
         (select count(*) from (select entry_id from ledger.journal_lines where org_id = $1 group by 1 having sum(debit_cents) <> sum(credit_cents)) x)::int as unbalanced,
         (select sum(l.debit_cents - l.credit_cents) from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = $1 and a.system_key = 'ar')::text as ar,
         (select sum(case when kind = 'invoice' then balance_cents else -balance_cents end) from ledger.invoices where org_id = $1 and deleted_at is null and status in ('sent','partially_paid','open'))::text as open,
         (select count(*) from (select account_id, period_month, sum(debit_cents) d, sum(credit_cents) c from ledger.journal_lines where org_id = $1 group by 1, 2) l
            full join (select * from ledger.account_month_totals where org_id = $1) t using (account_id, period_month) where l.d is distinct from t.debit_cents or l.c is distinct from t.credit_cents)::int as totals_off,
         (select count(*) from ledger.invoices i where i.org_id = $1 and i.deleted_at is null and i.total_cents <> (select coalesce(sum(amount_cents + tax_cents), 0) from ledger.invoice_lines l where l.invoice_id = i.id))::int as lines_off,
         (select count(*) from ledger.invoices i where i.org_id = $1 and i.status not in ('draft','void') and i.deleted_at is null
            and (case when i.kind = 'invoice' then i.total_cents else -i.total_cents end)
              <> (select coalesce(sum(l.debit_cents - l.credit_cents), 0) from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.invoice_id = i.id and a.system_key = 'ar'))::int as entry_off`,
      [org.orgId],
    );
    expect(facts).toEqual({
      unbalanced: 0,
      ar: facts!.open,
      open: facts!.open,
      totals_off: 0,
      lines_off: 0,
      entry_off: 0,
    });
    for (const [kind, from] of [
      ['invoice', 5],
      ['credit_note', 4],
    ] as const) {
      const rows = await org.query<{ n: number }>(
        `select substring(number from $3::int)::int as n from ledger.invoices where org_id = $1 and kind = $2 and number is not null order by 1`,
        [org.orgId, kind, from],
      );
      expect(rows.map((row) => row.n)).toEqual(rows.map((_, index) => 1001 + index));
    }
  }, 60_000);
});
