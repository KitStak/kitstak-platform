/**
 * Usage emails: the WMS order allowance at 80% (sent once a month by jobs/wms-orders.ts).
 * The WMS includes 10,000 shipped orders a month per warehouse. Each started block of 10,000 more
 * costs $500 on the next bill.
 */
import { formatMoney } from '../../catalog';
import { billingLink } from '../../links';
import type { EmailContent } from '../layout';
import { EmailPayloadError, asPayload, billingFooter, date, day, orgOf, portal, text, wholeNumber } from './shared';

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** '8,120'. */
function count(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

function plural(value: number, one: string, many: string): string {
  return `${count(value)} ${value === 1 ? one : many}`;
}

/** 'December' and the first day of the next month, both from 'YYYY-MM' in UTC. */
function monthWords(month: string): { name: string; nextStart: Date } {
  const match = MONTH_RE.exec(month);
  if (!match) throw new EmailPayloadError('The email payload has a bad month.');
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  const name = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, index, 1)));
  return { name, nextStart: new Date(Date.UTC(year, index + 1, 1)) };
}

function positive(value: number, key: string): number {
  if (value <= 0) throw new EmailPayloadError(`The email payload has no "${key}".`);
  return value;
}

export function wmsOrdersWarning(raw: unknown): EmailContent {
  const payload = asPayload(raw);
  const orgName = text(payload, 'orgName', 120);
  const portalUrl = portal(payload);
  const { name: monthName, nextStart } = monthWords(text(payload, 'month', 7));
  const orders = Math.max(0, wholeNumber(payload, 'orders'));
  const included = positive(wholeNumber(payload, 'includedOrders'), 'includedOrders');
  const warehouses = positive(wholeNumber(payload, 'warehouses'), 'warehouses');
  const blockOrders = positive(wholeNumber(payload, 'blockOrders'), 'blockOrders');
  const blockCents = positive(wholeNumber(payload, 'blockCents'), 'blockCents');
  date(payload, 'asOf');

  const percent = Math.floor((orders * 100) / included);
  const over = orders > included;
  const extra = Math.max(0, orders - included);
  const blocks = Math.ceil(extra / blockOrders);
  const place = warehouses === 1 ? 'Your warehouse is' : 'Your warehouses are';
  const blockPrice = formatMoney(blockCents, { trimZeroCents: true });

  const rows = [
    { label: `Shipped in ${monthName}`, value: plural(orders, 'order', 'orders') },
    { label: 'Included this month', value: `${count(included)} for ${plural(warehouses, 'warehouse', 'warehouses')}` },
    over
      ? { label: 'Over the allowance', value: plural(extra, 'order', 'orders') }
      : { label: 'Left before extra charges', value: plural(included - orders, 'order', 'orders') },
  ];
  const cost = over
    ? `So far that is ${plural(blocks, 'block', 'blocks')}, so ${formatMoney(blocks * blockCents, { trimZeroCents: true })} on your next bill.`
    : `Past ${count(included)} orders, each started block of ${count(blockOrders)} more orders is ${blockPrice}.`;

  return {
    subject: over ? `${place} past this month's included orders` : `${place} at ${percent}% of this month's orders`,
    preheader: `${count(orders)} of ${count(included)} orders shipped in ${monthName}. Each ${count(blockOrders)} more is ${blockPrice}.`,
    heading: over ? `You are past your ${count(included)} included orders` : `You have used ${percent}% of this month's orders`,
    blocks: [
      {
        kind: 'text',
        text: `${orgName} has shipped ${plural(orders, 'order', 'orders')} in ${monthName} so far. Your plan includes ${count(included)} a month.`,
      },
      { kind: 'facts', rows },
      { kind: 'text', text: cost },
      {
        kind: 'text',
        text: over
          ? `Each started block of ${count(blockOrders)} more orders is ${blockPrice}. We add it to your next bill.`
          : 'We add it to your next bill. Nothing changes in how you ship.',
      },
      { kind: 'note', text: `An order counts in the month it first ships. The count starts again on ${day(nextStart)}.` },
    ],
    button: { label: 'See usage', url: billingLink(portalUrl, { to: 'home' }, undefined, orgOf(payload)) },
    footer: billingFooter(orgName),
  };
}
