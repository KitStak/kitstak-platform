/**
 * The words of the estimate email, through the one KitStak mail layout. The customer gets the PDF
 * and a link where they can accept or decline. Pure: no database, no clock.
 */
import { renderContent, type EmailContent, type RenderedEmail } from '@kitstak/mail/layout';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { LINK_PLACEHOLDER } from './invoice-email';

export interface EstimateEmailFacts {
  readonly number: string;
  readonly shopName: string;
  readonly customerName: string;
  readonly totalCents: string;
  readonly expiresOn: string | null;
  readonly currency: string;
  /** A short note from the shop, shown under the greeting. */
  readonly message?: string | null;
}

export function estimateSubject(facts: EstimateEmailFacts): string {
  return `Estimate ${facts.number} from ${facts.shopName}`;
}

function content(facts: EstimateEmailFacts, link: string): EmailContent {
  const until = facts.expiresOn ? formatIsoDate(facts.expiresOn) : null;
  return {
    subject: estimateSubject(facts),
    preheader: `An estimate of ${formatCents(facts.totalCents, facts.currency)}${until ? `, good until ${until}` : ''}.`,
    heading: `Estimate ${facts.number}`,
    blocks: [
      { kind: 'text', text: `Hello ${facts.customerName},` },
      ...(facts.message?.trim() ? [{ kind: 'text' as const, text: facts.message.trim() }] : []),
      {
        kind: 'text',
        text: `${facts.shopName} sent you estimate ${facts.number}. The PDF is attached. Open it with the button below to accept it or turn it down.`,
      },
      {
        kind: 'facts',
        rows: [
          { label: 'Estimate', value: facts.number },
          { label: 'Total', value: formatCents(facts.totalCents, facts.currency) },
          ...(until ? [{ label: 'Good until', value: until }] : []),
        ],
      },
      { kind: 'note', text: `This is not a bill. Questions about it? Contact ${facts.shopName}.` },
    ],
    button: { label: 'View the estimate', url: link },
    footer: `${facts.shopName} sent this with KitStak Ledger.`,
    style: { tone: 'notice', eyebrow: 'Estimate', area: 'Ledger' },
  };
}

export function renderEstimateEmail(facts: EstimateEmailFacts, link: string): RenderedEmail {
  return renderContent(content(facts, link));
}

export function estimateEmailTextTemplate(facts: EstimateEmailFacts): string {
  return renderContent(content(facts, 'https://example.invalid/__link__')).text.replace(
    'https://example.invalid/__link__',
    LINK_PLACEHOLDER,
  );
}
