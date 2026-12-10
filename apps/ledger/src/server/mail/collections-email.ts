/**
 * The words of a payment reminder (docs/ledger/SPEC.md 4.6.2) and of a customer statement email,
 * through the one KitStak mail layout. A reminder lists each invoice it is about with what is left
 * to pay and a view link. The rule's own wording fills `{customer}`, `{invoices}` and `{link}`.
 * Pure: no database, no clock.
 */
import { renderContent, type EmailBlock, type EmailContent, type RenderedEmail } from '@kitstak/mail/layout';
import { fillReminder } from '@/lib/calc/reminders';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';

export interface ReminderInvoiceFacts {
  readonly number: string;
  /** What is still asked for: the undisputed balance. */
  readonly dueCents: string;
  readonly dueDate: string | null;
  readonly daysPastDue: number;
  /** The view link, or `{link}` in the kept copy. */
  readonly link: string;
}

export interface ReminderFacts {
  readonly shopName: string;
  readonly customerName: string;
  readonly subject: string;
  readonly body: string;
  readonly currency: string;
  readonly remitText: string | null;
  readonly invoices: readonly ReminderInvoiceFacts[];
}

function dueText(invoice: ReminderInvoiceFacts): string {
  if (invoice.daysPastDue > 0)
    return `${invoice.daysPastDue} ${invoice.daysPastDue === 1 ? 'day' : 'days'} past due`;
  if (invoice.daysPastDue === 0) return 'due today';
  return `due ${formatIsoDate(invoice.dueDate)}`;
}

export function invoiceLine(invoice: ReminderInvoiceFacts, currency: string): string {
  return `${invoice.number}: ${formatCents(invoice.dueCents, currency)}, ${dueText(invoice)}`;
}

function content(facts: ReminderFacts): EmailContent {
  const list = facts.invoices.map((invoice) => invoiceLine(invoice, facts.currency)).join('\n');
  const links =
    facts.invoices.length === 1
      ? facts.invoices[0]!.link
      : facts.invoices.map((invoice) => `${invoice.number}: ${invoice.link}`).join('\n');
  const filled = fillReminder(facts.body, { customer: facts.customerName, invoices: list, link: links });
  const paragraphs: EmailBlock[] = filled
    .split(/\n\s*\n/)
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text) => ({ kind: 'text' as const, text }));
  const total = facts.invoices.reduce((sum, invoice) => sum + BigInt(invoice.dueCents), BigInt(0));
  return {
    subject: facts.subject,
    preheader: `${formatCents(total, facts.currency)} open on ${facts.invoices.length === 1 ? facts.invoices[0]!.number : `${facts.invoices.length} invoices`}.`,
    heading:
      facts.invoices.length === 1
        ? `A reminder about ${facts.invoices[0]!.number}`
        : 'A reminder about your invoices',
    blocks: [
      ...paragraphs,
      {
        kind: 'lines',
        rows: facts.invoices.map((invoice) => ({
          label: `${invoice.number}, ${dueText(invoice)}`,
          amount: formatCents(invoice.dueCents, facts.currency),
        })),
        total: { label: 'Open', amount: formatCents(total, facts.currency) },
      },
      ...(facts.remitText ? [{ kind: 'text' as const, text: `How to pay: ${facts.remitText}` }] : []),
      {
        kind: 'note',
        text: `Already paid? Thank you, and please ignore this. Questions? Contact ${facts.shopName}.`,
      },
    ],
    button:
      facts.invoices.length === 1
        ? { label: `View ${facts.invoices[0]!.number}`, url: facts.invoices[0]!.link }
        : null,
    footer: `${facts.shopName} sent this reminder with KitStak Ledger.`,
    style: { tone: 'reminder', eyebrow: 'Payment reminder', area: 'Ledger' },
  };
}

export function renderReminderEmail(facts: ReminderFacts): RenderedEmail {
  return renderContent(content(facts));
}

export interface StatementEmailFacts {
  readonly shopName: string;
  readonly customerName: string;
  readonly asOf: string;
  readonly openCents: string;
  readonly pastDueCents: string;
  readonly currency: string;
  readonly remitText: string | null;
}

export function statementSubject(facts: Pick<StatementEmailFacts, 'shopName' | 'asOf'>): string {
  return `Your statement from ${facts.shopName}, as of ${formatIsoDate(facts.asOf)}`;
}

export function renderStatementEmail(facts: StatementEmailFacts): RenderedEmail {
  return renderContent({
    subject: statementSubject(facts),
    preheader: `${formatCents(facts.openCents, facts.currency)} open as of ${formatIsoDate(facts.asOf)}.`,
    heading: 'Your statement',
    blocks: [
      { kind: 'text', text: `Hello ${facts.customerName},` },
      {
        kind: 'text',
        text: `Here is your statement from ${facts.shopName}. It lists every open invoice and credit as of ${formatIsoDate(facts.asOf)}. The PDF is attached.`,
      },
      {
        kind: 'facts',
        rows: [
          { label: 'Open', value: formatCents(facts.openCents, facts.currency) },
          { label: 'Past due', value: formatCents(facts.pastDueCents, facts.currency) },
        ],
      },
      ...(facts.remitText ? [{ kind: 'text' as const, text: `How to pay: ${facts.remitText}` }] : []),
      { kind: 'note', text: `Questions about this? Contact ${facts.shopName}.` },
    ],
    button: null,
    footer: `${facts.shopName} sent this with KitStak Ledger.`,
    style: { tone: 'notice', eyebrow: 'Statement', area: 'Ledger' },
  });
}
