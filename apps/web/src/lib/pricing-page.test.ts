/**
 * The pricing page and the calculator, checked the way a visitor reads them: the rendered text, the
 * links behind the buttons, and the copy rules (docs/billing/SPEC.md sections 0 and 4).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHandoff } from '@kitstak/billing/handoff';
import { describe, expect, test } from 'vitest';
import { metadata as pricingMetadata } from '@/app/pricing/page';
import sitemap from '@/app/sitemap';
import { Footer } from '@/components/footer';
import { PRIMARY_NAV } from '@/components/nav/nav-data';
import { BillingRules } from '@/components/pricing/billing-rules';
import {
  BILLING_RULES,
  CALCULATOR,
  CARDS_NOTE,
  HERO,
  PRICING_FAQ,
} from '@/components/pricing/pricing-content';
import { PricingExplorer } from '@/components/pricing/pricing-explorer';
import { PriceBand } from '@/components/product/price-band';
import { COMING_SOON, LINKS, PLANNED_PRODUCT_IDS, PRODUCT_IDS, ROUTES } from '@/components/site-links';
import { BundleCalculator, PriceCalculator } from '@/components/stak/bundle-calculator';
import { AccountStep } from '@/components/wizard/account-step';
import { CALCULATOR_START } from './calculator';
import { CATALOG, formatMoney, listPrice, quote } from './pricing';
import type { PlanSelection } from './pricing';

const noop = () => {};

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&#x27;', "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function hrefs(html: string): readonly string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => (match[1] ?? '').replaceAll('&amp;', '&'));
}

function testIdText(html: string, id: string): string | null {
  const match = new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(html);
  return match ? (match[1] ?? '') : null;
}

function calculator(selection: PlanSelection): string {
  return renderToStaticMarkup(
    createElement(PriceCalculator, { selection, onChange: noop, source: 'pricing' }),
  );
}

const explorer = renderToStaticMarkup(createElement(PricingExplorer));

describe('pricing page: the parts SPEC 4.2 lists', () => {
  test('has the heading and the monthly and yearly switch', () => {
    expect(`${HERO.titleTop} ${HERO.titleBottom}`).toBe('Simple prices. Pay only for the apps you use.');
    expect(text(explorer)).toContain('Simple prices. Pay only for the apps you use.');
    expect(text(explorer)).toContain('Monthly');
    expect(text(explorer)).toContain('Yearly, save 15%');
    expect(explorer.match(/<h1/g)).toHaveLength(1);
  });

  test('says the trial length and the bundle rule under the heading and the cards', () => {
    expect(HERO.lead).toBe(
      'Try every app free for 14 days, or 30 days with the WMS. No card needed. Cancel any time.',
    );
    expect(CARDS_NOTE).toBe('Use two or more apps and save 20% on every app but your largest.');
    expect(text(explorer)).toContain(HERO.lead);
    expect(text(explorer)).toContain(CARDS_NOTE);
  });

  test('has one card for each app with its price in words and a start button', () => {
    for (const id of PRODUCT_IDS) {
      expect(explorer).toContain(`data-testid="price-card-${id}"`);
      expect(testIdText(explorer, `price-card-figure-${id}`)).toBe(listPrice(id));
    }
    const all = text(explorer);
    expect(all).toContain('$49 per user each month');
    expect(all).toContain('$1,329 per warehouse each month');
    expect(all).toContain('$22 per user each month');
    expect(all).toContain('$169 each month for your whole team. Up to 5 seats.');
    expect(all).toContain('$7 per person each month. 5 people minimum.');
    // Only the Crew card names a minimum.
    expect(all.match(/people minimum/g)).toHaveLength(1);
    // One label for one action: the four cards and the calculator's bar all say "Start free".
    expect(explorer.match(/>Start free</g)).toHaveLength(PRODUCT_IDS.length + 1);
    expect(text(explorer)).not.toMatch(/Start my free trial|Start free trial|Set up your Stak/);
  });

  test('each start button goes straight to portal sign-up with that app, from the pricing page', () => {
    const starts = hrefs(explorer).filter((href) => href.startsWith(`${LINKS.portal}/signup`));
    const carts = starts.map((href) => parseHandoff(new URL(href).searchParams));

    for (const id of PRODUCT_IDS) {
      expect(carts).toContainEqual({
        selection: { products: [id], seats: 1, warehouses: 1, people: 1, interval: 'monthly' },
        profile: {},
        source: 'pricing',
      });
    }
  });

  test('Crew prices by people on the floor, with its own stepper beside warehouses', () => {
    const off = calculator(CALCULATOR_START);
    const crew = calculator({ ...CALCULATOR_START, products: ['crew'], people: 40 });

    expect(off).toContain('data-testid="plan-people"');
    expect(text(off)).toContain('For Crew');
    expect(text(crew)).toContain('Everyone Crew schedules, temps included');
    // $7 a person for 40 people, one app, monthly: 40 x $7 = $280.
    expect(testIdText(crew, 'quote-total')).toBe(
      formatMoney(quote({ ...CALCULATOR_START, products: ['crew'], people: 40 }).totalCents),
    );
    expect(testIdText(crew, 'quote-total')).toBe('$280.00');
    expect(testIdText(crew, 'quote-line-crew')).toBe('Crew: 40 people x $7 = $280 per month');
    const start = hrefs(crew).find((href) => href.startsWith(`${LINKS.portal}/signup`));
    expect(parseHandoff(new URL(start ?? '').searchParams).selection).toMatchObject({
      products: ['crew'],
      people: 40,
    });
  });

  test('Crew pays for at least 5 people, and the math line says so', () => {
    const two = calculator({ ...CALCULATOR_START, products: ['crew'], people: 2 });

    // 2 people on the floor still pay for 5: 5 x $7 = $35.
    expect(testIdText(two, 'quote-line-crew')).toBe('Crew: 5 people x $7 = $35 per month (5 people minimum)');
    expect(testIdText(two, 'quote-total')).toBe('$35.00');
  });

  test('under the total: the trial line, the trial button with the cart, and "Help me choose"', () => {
    const html = calculator(CALCULATOR_START);

    expect(testIdText(html, 'quote-total')).toBe('$1,525.00');
    expect(text(html)).toContain('14 days free, 30 with the WMS. No card needed.');
    expect(text(html)).toContain('Start free');
    const start = hrefs(html).find((href) => href.startsWith(`${LINKS.portal}/signup`));
    expect(parseHandoff(new URL(start ?? '').searchParams)).toEqual({
      selection: CALCULATOR_START,
      profile: {},
      source: 'pricing',
    });
    expect(text(html)).toContain('Help me choose');
    expect(hrefs(html)).toContain(
      '/get-started?stack=crm%2Cwms&seats=5&warehouses=1&people=1&billing=monthly',
    );
  });

  test('explains billing in four parts, with the worked example from the catalog', () => {
    const rules = text(renderToStaticMarkup(createElement(BillingRules)));

    expect(BILLING_RULES).toHaveLength(4);
    expect(rules).toContain(
      // Half of the $49 seat is $24.50.
      'Add 1 CRM seat halfway through the month and you pay $24.50 today, then $49 more each month.',
    );
    expect(rules).toContain(`You get ${CATALOG.trialDays} days with full access`);
    expect(rules).toContain(
      'You get 14 days with full access to the apps you pick. With the WMS you get 30 days, because a warehouse takes longer to set up.',
    );
    expect(rules).toMatch(/Cancel any time/);
    expect(rules).toMatch(/Your data stays yours/);
  });

  test('answers the four questions the spec names, in its words', () => {
    const answerTo = (question: string) => PRICING_FAQ.find((item) => item.question === question)?.answer;

    expect(answerTo('What happens when my trial ends?')).toBe(
      'Your apps become view only. Nothing is deleted. Pick a plan to keep working.',
    );
    expect(answerTo('Can I change seats later?')).toBe('Yes. Any time. You pay only for the days left.');
    expect(answerTo('Can I cancel?')).toBe(
      'Yes. Two clicks in Billing. You keep access until the end of the period.',
    );
    expect(answerTo('Do I need a demo to buy the WMS?')).toBe(
      'No. Start the trial and add warehouses yourself.',
    );
  });

  test('answers the card, bundle and Crew questions with the current rules', () => {
    const answerTo = (question: string) => PRICING_FAQ.find((item) => item.question === question)?.answer;

    expect(answerTo('Do I need a card to start?')).toBe(
      'No. The free trial needs no card. Add one only when you pick a plan.',
    );
    expect(answerTo('How does the bundle discount work?')).toBe(
      'With two or more apps you save 20% on every app but your largest. Your largest app is the one that costs the most each month. The discount starts the moment you add a second app. It stops if you go back to one.',
    );
    expect(answerTo('Who counts as a person in Crew?')).toBe(
      'Everyone Crew schedules, temps included. $7 per person each month, for at least 5 people. They do not need a login.',
    );
  });

  test('is in the header, the footer and the sitemap', () => {
    expect(ROUTES.pricing).toBe('/pricing');
    expect(PRIMARY_NAV).toContainEqual({ href: '/pricing', label: 'Pricing' });
    expect(hrefs(renderToStaticMarkup(createElement(Footer)))).toContain('/pricing');
    expect(sitemap().map((entry) => entry.url)).toContain('https://kitstak.com/pricing');
    expect(pricingMetadata.alternates).toEqual({ canonical: '/pricing' });
  });
});

describe('calculator: the same lines as the portal picker', () => {
  test('monthly: one math line per app, the bundle discount as dollars, the total', () => {
    const html = calculator(CALCULATOR_START);

    expect(testIdText(html, 'quote-line-crm')).toBe('CRM: 5 users x $49 = $245 per month');
    expect(testIdText(html, 'quote-line-wms')).toBe('WMS: 1 warehouse x $1,329 = $1,329 per month');
    // $245 + $1,329 = $1,574. The WMS is the largest, so only CRM gets 20% off: $49.
    expect(testIdText(html, 'quote-list')).toBe('$1,574.00');
    expect(testIdText(html, 'quote-bundle-discount')).toBe('-$49.00');
    expect(testIdText(html, 'quote-yearly-discount')).toBeNull();
    expect(testIdText(html, 'quote-total')).toBe('$1,525.00');
    expect(text(html)).toContain('Bundle discount (20% off every app but WMS)');
    expect(text(html)).toContain('Bundle discount applied: 20% off every app but your largest.');
    expect(text(html)).toContain('You save $49.00 each month.');
  });

  test('yearly: both discounts, the yearly total and the per month view', () => {
    const html = calculator({ ...CALCULATOR_START, interval: 'yearly' });

    // List $1,574 x 12 = $18,888. 15% off = $2,833.20. Bundle on CRM only: 5 x ($499.80 - $399.84) = $499.80.
    // Total $18,888 - $2,833.20 - $499.80 = $15,555. Per month $15,555 / 12 = $1,296.25.
    expect(testIdText(html, 'quote-list')).toBe('$18,888.00');
    expect(testIdText(html, 'quote-yearly-discount')).toBe('-$2,833.20');
    expect(testIdText(html, 'quote-bundle-discount')).toBe('-$499.80');
    expect(testIdText(html, 'quote-total')).toBe('$15,555.00');
    expect(testIdText(html, 'quote-monthly-equivalent')).toBe('$1,296.25');
    expect(text(html)).toContain('per year');
    expect(text(html)).toContain('That is $1,296.25 per month.');
  });

  test('every total on screen is the shared quote, to the cent, for every stack', () => {
    const count = 2 ** PRODUCT_IDS.length;
    for (let bits = 1; bits < count; bits += 1) {
      for (const interval of ['monthly', 'yearly'] as const) {
        const selection: PlanSelection = {
          products: PRODUCT_IDS.filter((_id, bit) => (bits >> bit) & 1),
          seats: 7,
          warehouses: 3,
          people: 1,
          interval,
        };
        expect(testIdText(calculator(selection), 'quote-total')).toBe(
          formatMoney(quote(selection).totalCents),
        );
      }
    }
  });

  test('one app: nudges toward the bundle; no app: says what to do and offers no dead button', () => {
    const one = calculator({ ...CALCULATOR_START, products: ['crm'] });
    const none = calculator({ ...CALCULATOR_START, products: [] });

    expect(text(one)).toContain('Add a second app and save 20% on the smaller one.');
    expect(text(one)).not.toContain('on both');
    expect(text(none)).toContain('Pick an app to see your price.');
    expect(text(none)).toContain('Pick at least one app.');
    expect(none).toMatch(/<button[^>]*disabled=""[^>]*data-testid="plan-submit"/);
    expect(hrefs(none).filter((href) => href.includes('/signup'))).toEqual([]);
  });

  test('a team bigger than Pulse covers gets the plain note, not a made up price', () => {
    const html = calculator({ products: ['pulse'], seats: 9, warehouses: 1, people: 1, interval: 'monthly' });

    expect(testIdText(html, 'quote-total')).toBe('$169.00');
    expect(text(html)).toContain('The Pulse price covers up to 5 seats. For a bigger team, talk to us .');
  });

  test('app rows are real switches and the steppers are labeled', () => {
    const html = calculator(CALCULATOR_START);

    expect(html.match(/role="switch"/g)).toHaveLength(PRODUCT_IDS.length);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(2);
    for (const label of ['Fewer people', 'More people', 'Fewer warehouses', 'More warehouses']) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html).toContain('aria-label="People"');
    expect(html).toContain('role="radiogroup"');
  });

  test('the calculator on the products page opens with the same cart', () => {
    expect(testIdText(renderToStaticMarkup(createElement(BundleCalculator)), 'quote-total')).toBe(
      '$1,525.00',
    );
  });
});

describe('product pages', () => {
  test.each(PRODUCT_IDS)(
    'the %s price band starts a trial with that app and shows the catalog price',
    (id) => {
      const html = renderToStaticMarkup(createElement(PriceBand, { product: id, included: [] }));
      const start = hrefs(html).find((href) => href.startsWith(`${LINKS.portal}/signup`));

      expect(text(html)).toContain(listPrice(id));
      expect(text(html)).toContain('Start free');
      expect(text(html)).toContain('14 days free, 30 with the WMS. No card needed.');
      expect(text(html)).toContain('Save 20% on every app but your largest when you have two or more.');
      expect(parseHandoff(new URL(start ?? '').searchParams)).toEqual({
        selection: { products: [id], seats: 1, warehouses: 1, people: 1, interval: 'monthly' },
        profile: {},
        source: 'product',
      });
      expect(hrefs(html)).toContain(`/pricing?stack=${id}#calculator`);
      // Crew pays for at least 5 people, and its band says so under the price. No other app has a minimum.
      if (id === 'crew') expect(text(html)).toContain('5 people minimum.');
      else expect(text(html)).not.toContain('minimum');
    },
  );
});

describe('wizard account step', () => {
  const html = renderToStaticMarkup(
    createElement(AccountStep, {
      account: { name: '', email: '', company: '' },
      errors: {},
      onChange: noop,
    }),
  );

  test('asks for name, work email and company with the right browser hints', () => {
    expect(html).toMatch(/autocomplete="name"/i);
    expect(html).toMatch(/type="email"[^>]*autocomplete="email"/i);
    expect(html).toMatch(/autocomplete="organization"/i);
    expect(html.match(/<input/g)).toHaveLength(3);
  });

  test('says what happens next: a password, the free trial, the setup plan', () => {
    const all = text(html);

    expect(all).toContain('What happens next');
    expect(all).toContain('Pick a password');
    expect(all).toContain('Start your free trial 14 days free, 30 with the WMS. No card needed.');
    expect(all).toContain('Follow your setup plan');
  });
});

/* ------------------------------------------------------------------ Copy rules */

/**
 * No em dash, no en dash, no double hyphen, no placeholder words. "Coming soon" is allowed only on
 * the Crew and Ledger cards, which the test below checks.
 */
const BANNED = /[—–]|--|lorem|preliminary/i;

function sentences(copy: string): readonly string[] {
  return copy
    .split(/(?<=[.?!])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function words(sentence: string): number {
  return sentence.split(/\s+/).filter((word) => /[A-Za-z0-9$]/.test(word)).length;
}

describe('copy rules on the new pricing surfaces', () => {
  const written = [
    `${HERO.titleTop} ${HERO.titleBottom}`,
    HERO.lead,
    CARDS_NOTE,
    CALCULATOR.title,
    CALCULATOR.lead,
    ...BILLING_RULES.flatMap((rule) => [rule.title, ...rule.lines]),
    ...PRICING_FAQ.flatMap((item) => [item.question, item.answer]),
    String(pricingMetadata.description),
  ];
  const rendered = [
    text(explorer),
    text(calculator(CALCULATOR_START)),
    text(calculator({ ...CALCULATOR_START, interval: 'yearly' })),
    text(calculator({ ...CALCULATOR_START, products: [] })),
    text(calculator({ products: ['pulse'], seats: 9, warehouses: 1, people: 1, interval: 'monthly' })),
    text(renderToStaticMarkup(createElement(BillingRules))),
    text(renderToStaticMarkup(createElement(PriceBand, { product: 'pulse', included: [] }))),
  ];

  test('no em dash, en dash, double hyphen or placeholder words', () => {
    for (const copy of [...written, ...rendered]) expect(copy).not.toMatch(BANNED);
  });

  test('says "Coming soon" only for Crew and Ledger, never on an app you can buy', () => {
    const card = (id: string) =>
      new RegExp(`data-testid="price-card-${id}"[\\s\\S]*?</article>`).exec(explorer)?.[0] ?? '';
    for (const id of [...PRODUCT_IDS, ...PLANNED_PRODUCT_IDS]) expect(card(id), id).not.toBe('');
    for (const id of PRODUCT_IDS) expect(card(id), id).not.toContain(COMING_SOON);
    for (const id of PLANNED_PRODUCT_IDS) expect(card(id), id).toContain(COMING_SOON);
  });

  test('every sentence is 20 words or fewer', () => {
    for (const copy of written) {
      for (const sentence of sentences(copy)) {
        expect(words(sentence), sentence).toBeLessThanOrEqual(20);
      }
    }
  });

  test('every dollar figure on the pricing page shows its cents unless it is a whole dollar list price', () => {
    const figures = rendered.join(' ').match(/-?\$[\d,]+(\.\d+)?/g) ?? [];
    const listPrices = new Set<string>([...PRODUCT_IDS, ...PLANNED_PRODUCT_IDS].map(listPrice));
    // "$245" and "$1,329" inside a math line are list price times quantity, written by the shared quote.
    const mathFigures = new Set(
      rendered
        .join(' ')
        .match(/= \$[\d,]+ per month/g)
        ?.map((part) => part.replace('= ', '').replace(' per month', '')) ?? [],
    );

    expect(figures.length).toBeGreaterThan(20);
    for (const figure of figures) {
      if (/\.\d{2}$/.test(figure)) continue;
      expect(listPrices.has(figure) || mathFigures.has(figure), figure).toBe(true);
    }
  });
});
