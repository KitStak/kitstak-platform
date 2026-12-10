/**
 * The words of the invoice email (docs/ledger/SPEC.md 4.5.8), through the one KitStak mail layout.
 * The view link is a placeholder `{link}` until the moment of sending, because the token behind it
 * is never stored (public-links.ts). Pure: no database, no clock.
 */
import { renderContent, type EmailContent, type RenderedEmail } from '@kitstak/mail/layout';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';

export const LINK_PLACEHOLDER = '{link}';

export interface InvoiceEmailFacts {
  readonly kind: 'invoice' | 'credit_note';
  readonly number: string;
  readonly shopName: string;
  readonly customerName: string;
  readonly totalCents: string;
  readonly balanceCents: string;
  readonly dueDate: string | null;
  readonly currency: string;
  readonly remitText: string | null;
  /** The template's own subject line, when a recurring invoice has one. */
  readonly subject?: string | null;
  /** A short note from the shop, shown under the greeting. */
  readonly message?: string | null;
}

export function invoiceSubject(facts: InvoiceEmailFacts): string {
  const own = facts.subject?.trim();
  if (own) return own;
  return facts.kind === 'invoice'
    ? `Invoice ${facts.number} from ${facts.shopName}`
    : `Credit note ${facts.number} from ${facts.shopName}`;
}

function content(facts: InvoiceEmailFacts, link: string): EmailContent {
  const invoice = facts.kind === 'invoice';
  const due = facts.dueDate ? formatIsoDate(facts.dueDate) : null;
  const rows = [
    { label: invoice ? 'Invoice' : 'Credit note', value: facts.number },
    { label: 'Total', value: formatCents(facts.totalCents, facts.currency) },
    ...(invoice ? [{ label: 'Amount due', value: formatCents(facts.balanceCents, facts.currency) }] : []),
    ...(invoice && due ? [{ label: 'Due date', value: due }] : []),
  ];
  return {
    subject: invoiceSubject(facts),
    preheader: invoice
      ? `${formatCents(facts.balanceCents, facts.currency)} due${due ? ` by ${due}` : ''}.`
      : `A credit of ${formatCents(facts.totalCents, facts.currency)}.`,
    heading: invoice ? `Invoice ${facts.number}` : `Credit note ${facts.number}`,
    blocks: [
      { kind: 'text', text: `Hello ${facts.customerName},` },
      ...(facts.message?.trim() ? [{ kind: 'text' as const, text: facts.message.trim() }] : []),
      {
        kind: 'text',
        text: invoice
          ? `${facts.shopName} sent you invoice ${facts.number}. The PDF is attached, and you can open it online with the button below.`
          : `${facts.shopName} sent you credit note ${facts.number}. It takes this amount off what you owe. The PDF is attached.`,
      },
      { kind: 'facts', rows },
      ...(invoice && facts.remitText
        ? [{ kind: 'text' as const, text: `How to pay: ${facts.remitText}` }]
        : []),
      { kind: 'note', text: `Questions about this? Contact ${facts.shopName}.` },
    ],
    button: { label: invoice ? 'View the invoice' : 'View the credit note', url: link },
    footer: `${facts.shopName} sent this with KitStak Ledger.`,
    style: { tone: 'notice', eyebrow: invoice ? 'Invoice' : 'Credit note', area: 'Ledger' },
  };
}

/** The finished email for one send, with the real view link. */
export function renderInvoiceEmail(facts: InvoiceEmailFacts, link: string): RenderedEmail {
  return renderContent(content(facts, link));
}

/** The plain text kept on `ledger.emails`, with `{link}` where the view link goes. */
export function invoiceEmailTextTemplate(facts: InvoiceEmailFacts): string {
  return renderContent(content(facts, 'https://example.invalid/__link__')).text.replace(
    'https://example.invalid/__link__',
    LINK_PLACEHOLDER,
  );
}
