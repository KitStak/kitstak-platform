/** The invoice PDF and email text (docs/ledger/SPEC.md 4.5.8, 4.5.5): what a customer reads. */
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { InvoiceDocument } from '@/server/domain/invoice-document';
import {
  invoiceEmailTextTemplate,
  renderInvoiceEmail,
  type InvoiceEmailFacts,
} from '@/server/mail/invoice-email';
import { allowRequest } from '@/server/http/rate-limit';
import { pdfText, renderInvoicePdf } from './invoice';

/** The words drawn on the pages: every `<hex> Tj` of every content stream. */
function drawn(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString('latin1');
  let out = '';
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      content = match[1]!;
    }
    for (const word of content.matchAll(/<([0-9A-Fa-f]+)> Tj/g))
      out += `${Buffer.from(word[1]!, 'hex').toString('latin1')}\n`;
  }
  return out;
}

const line = (
  description: string,
  quantity: string,
  unitPrice: string,
  amountCents: string,
  rate: number | null = null,
  taxCents = '0',
) => ({
  id: description,
  position: 0,
  itemId: null,
  itemCode: null,
  description,
  quantity,
  unitPrice,
  amountCents,
  accountId: 'a',
  accountLabel: '4000 Kitting',
  taxRateId: rate === null ? null : 'r',
  taxRateName: rate === null ? null : 'Texas: Austin 8.25%',
  rateMillionths: rate,
  taxCents,
  serviceDate: null,
  showQuantity: true,
  inDispute: false,
});

const doc = (patch: Partial<InvoiceDocument> = {}): InvoiceDocument => ({
  id: 'i',
  orgId: 'o',
  kind: 'invoice',
  number: 'INV-1042',
  status: 'sent',
  issueDate: '2026-11-21',
  dueDate: '2026-12-21',
  termsId: null,
  termsName: 'Net 30',
  poNumber: 'HRC-5521',
  memo: null,
  internalNote: 'TEAM ONLY',
  currency: 'USD',
  subtotalCents: '1597700',
  taxCents: '866',
  totalCents: '1598566',
  appliedCents: '0',
  creditedCents: '0',
  writtenOffCents: '0',
  balanceCents: '1598566',
  sentAt: null,
  sendCount: 1,
  voidReason: null,
  creditForInvoiceId: null,
  creditForNumber: null,
  recurringInvoiceId: null,
  source: 'manual',
  version: 1,
  lastEntryId: null,
  customer: {
    id: 'c',
    code: 'HRB',
    name: 'Harbor Roast Collective',
    billingContactName: 'Owen Caldwell',
    billingEmails: ['ap@harborroast.example'],
    billingAddress: null,
    sentTo: ['ap@harborroast.example'],
    current: { name: 'Harbor Roast Collective', billingContactName: 'Owen Caldwell' },
  },
  shop: { name: 'KitStak Fulfillment', address: null, remitText: 'Pay by ACH.', footer: true, logo: null },
  lines: [
    line('Storage, pallet months', '412.000', '18.5000', '762200'),
    line('Kit assembly', '3000.000', '2.7500', '825000'),
    line('Labels', '3000.000', '0.0350', '10500', 82500, '866'),
  ],
  taxByRate: [
    {
      taxRateId: 'r',
      name: 'Texas: Austin 8.25%',
      rateMillionths: 82500,
      baseCents: '10500',
      taxCents: '866',
    },
  ],
  discount: null,
  ...patch,
});

describe('invoice PDF', () => {
  it('prints INV-1042 so it adds up on paper, and nothing internal', async () => {
    const text = drawn(await renderInvoicePdf(doc()));
    for (const words of [
      'INV-1042',
      'Harbor Roast Collective',
      'Nov 21, 2026',
      'Dec 21, 2026',
      'Net 30',
      'HRC-5521',
      '$7,622.00',
      '$8,250.00',
      '$105.00',
      '$0.0350',
      '$18.50',
      '412',
      '3,000',
      'Texas: Austin 8.25% on $105.00',
      '$8.66',
      '$15,985.66',
      'Pay by ACH.',
      'Sent with KitStak Ledger',
    ]) {
      expect(text, words).toContain(words);
    }
    expect(text).not.toContain('TEAM ONLY');
    expect(text).not.toContain('4000 Kitting');
  });

  it('prints the discount under the subtotal, before tax', async () => {
    const text = drawn(
      await renderInvoicePdf(
        doc({
          subtotalCents: '1437930',
          discount: {
            label: 'Discount (10%)',
            kind: 'percent',
            value: '10',
            amountCents: '-159770',
            itemsSubtotalCents: '1597700',
          },
        }),
      ),
    );
    for (const words of [
      'Subtotal',
      '$15,977.00',
      'Discount (10%)',
      '-$1,597.70',
      'Subtotal after discount',
      '$14,379.30',
    ])
      expect(text, words).toContain(words);
  });

  it('stamps a void one, hides the foot line when it is off, and prints quantity only when it multiplies to the amount', async () => {
    const text = drawn(
      await renderInvoicePdf(
        doc({
          status: 'void',
          shop: { ...doc().shop, footer: false },
          lines: [{ ...line('WMS minimum', '7.000', '3.3300', '5000'), showQuantity: false }],
        }),
      ),
    );
    expect(text).toContain('VOID');
    expect(text).not.toContain('Sent with KitStak Ledger');
    expect(text).not.toContain('$3.33');
  });

  it('flows over pages, wraps long words and survives any script', async () => {
    const lines = Array.from({ length: 90 }, (_, index) =>
      line(`${index} ${'x'.repeat(index === 3 ? 300 : 5)}`, '1.000', '1.0000', '100'),
    );
    const bytes = await renderInvoicePdf(doc({ lines, memo: 'Merci — 日本 \u{1F4E6}' }));
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(2);
    expect(pdfText('“hi” — 日')).toBe('"hi"   ?');
  });
});

describe('invoice email', () => {
  const facts: InvoiceEmailFacts = {
    kind: 'invoice',
    number: 'INV-1042',
    shopName: 'A & <b>B</b>',
    customerName: 'Owen',
    totalCents: '1598566',
    balanceCents: '1598566',
    dueDate: '2026-12-21',
    currency: 'USD',
    remitText: 'Pay by ACH.',
  };

  it('holds the amount, the due date and the link, and escapes user text', () => {
    const mail = renderInvoiceEmail(facts, 'https://ledger.kitstak.app/i/tok');
    expect(mail.text).toContain('https://ledger.kitstak.app/i/tok');
    expect(mail.text).toContain('$15,985.66');
    expect(mail.text).toContain('Dec 21, 2026');
    expect(mail.html).not.toContain('<b>B</b>');
  });

  it('keeps a template with no link in it for the books', () => {
    const text = invoiceEmailTextTemplate(facts);
    expect(text).toContain('{link}');
    expect(text).not.toContain('example.invalid');
  });
});

describe('public rate limit', () => {
  it('allows the limit, refuses the next, and opens again after the window', () => {
    for (let i = 0; i < 3; i += 1) expect(allowRequest('t', 3, 1000, 5000)).toBe(true);
    expect(allowRequest('t', 3, 1000, 5500)).toBe(false);
    expect(allowRequest('t', 3, 1000, 6000)).toBe(true);
  });
});

describe('a line in dispute (4.6.4)', () => {
  it('is marked "In dispute" on the PDF', async () => {
    const lines = doc().lines.map((row, index) => (index === 2 ? { ...row, inDispute: true } : row));
    expect(drawn(await renderInvoicePdf(doc({ lines })))).toContain('In dispute');
    expect(drawn(await renderInvoicePdf(doc()))).not.toContain('In dispute');
  });
});
