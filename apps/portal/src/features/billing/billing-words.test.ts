/**
 * The words on the billing screens (SPEC 6.1 and 6.3). Every sentence is built from a real
 * `PlanState` made by `derivePlanState`, so these tests break when the plan rules or the copy drift.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SELECTION, PRODUCT_IDS, type PlanSelection, type ProductId } from '@kitstak/billing/catalog';
import {
  derivePlanState,
  type PlanEntitlementInput,
  type PlanPhase,
  type PlanState,
  type PlanStateInput,
  type PlanSubscriptionInput,
} from '@kitstak/billing/plan-state';
import {
  addAppDeltaCents,
  addAppPriceNote,
  addMonthsUtc,
  cardExpiry,
  cardLabel,
  describeChange,
  flatSeatApps,
  onePersonSavingCents,
  oneSeatSavingCents,
  sameSelection,
  showsSeats,
  usesPeople,
} from './format';
import { invoiceOutcomeLine, invoiceStatus, invoiceTitle, isCreditInvoice } from './invoices/invoice-words';
import { memberLine, nextChargeCopy, phaseCopy } from './phase-copy';

const NOW = new Date('2026-11-23T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const days = (count: number) => new Date(NOW.getTime() + count * DAY);
const CART: PlanSelection = {
  products: ['crm', 'wms'],
  seats: 5,
  warehouses: 1,
  people: 1,
  interval: 'monthly',
};
const VISA = { brand: 'visa', last4: '4242', expMonth: 8, expYear: 2028 };

function noRows(): Record<ProductId, PlanEntitlementInput | null> {
  return { crm: null, wms: null, projects: null, pulse: null, crew: null, ledger: null };
}

function subscription(over: Partial<PlanSubscriptionInput> = {}): PlanSubscriptionInput {
  return {
    status: 'active',
    interval: 'monthly',
    seats: 5,
    warehouses: 1,
    // CART as billed: WMS $1,329 at full price (the largest app), CRM 5 x $39.20 = $196. $1,525.
    items: [
      { product: 'crm', quantity: 5, unitCents: 3920 },
      { product: 'wms', quantity: 1, unitCents: 132900 },
    ],
    recurringCents: 152500,
    currentPeriodEnd: days(30),
    trialEnd: null,
    cancelAtPeriodEnd: false,
    cancelAt: null,
    canceledAt: null,
    endedAt: null,
    pauseStartsAt: null,
    pauseResumesAt: null,
    pastDueSince: null,
    amountDueCents: null,
    nextPaymentAttempt: null,
    paymentMethod: VISA,
    ...over,
  };
}

function state(over: Partial<PlanStateInput> = {}): PlanState {
  return derivePlanState({
    orgId: 'org_1',
    mode: 'test_gateway',
    now: NOW,
    account: null,
    subscription: null,
    entitlements: noRows(),
    usage: { seatsUsed: 3, pendingInvites: 0, warehousesUsed: 1 },
    ...over,
  });
}

const paidRows = (): Record<ProductId, PlanEntitlementInput | null> => ({
  ...noRows(),
  crm: { status: 'active', source: 'stripe', periodEnd: days(30), access: 'full' },
  wms: { status: 'active', source: 'stripe', periodEnd: days(30), access: 'full' },
});
const trialRows = (
  access: 'full' | 'read_only' = 'full',
): Record<ProductId, PlanEntitlementInput | null> => ({
  ...noRows(),
  crm: { status: 'trialing', source: 'trial', periodEnd: days(9), access },
  wms: { status: 'trialing', source: 'trial', periodEnd: days(9), access },
});
const trialAccount = (endsIn: number) => ({
  cart: CART,
  trialStartedAt: days(endsIn - 14),
  trialEndsAt: days(endsIn),
});

const STATES: Readonly<Record<PlanPhase, PlanState>> = {
  none: state(),
  trial: state({ account: trialAccount(9), entitlements: trialRows() }),
  trial_ended: state({ account: trialAccount(-1), entitlements: trialRows('read_only') }),
  active: state({ subscription: subscription(), entitlements: paidRows() }),
  past_due: state({
    subscription: subscription({
      status: 'past_due',
      pastDueSince: days(-1),
      amountDueCents: 152500,
      nextPaymentAttempt: days(2),
    }),
    entitlements: paidRows(),
  }),
  unpaid: state({
    subscription: subscription({ status: 'past_due', pastDueSince: days(-9), amountDueCents: 152500 }),
    entitlements: paidRows(),
  }),
  cancel_scheduled: state({
    subscription: subscription({ cancelAtPeriodEnd: true }),
    entitlements: paidRows(),
  }),
  pause_scheduled: state({
    subscription: subscription({ pauseStartsAt: days(30), pauseResumesAt: days(91) }),
    entitlements: paidRows(),
  }),
  paused: state({
    subscription: subscription({ pauseStartsAt: days(-2), pauseResumesAt: days(59) }),
    entitlements: paidRows(),
  }),
  ended: state({
    subscription: subscription({ status: 'canceled', endedAt: days(-3) }),
    entitlements: paidRows(),
  }),
};

describe('fixtures', () => {
  it('cover every phase', () => {
    for (const [phase, built] of Object.entries(STATES)) expect(built.phase).toBe(phase);
  });
});

describe('phaseCopy', () => {
  const copy = (phase: PlanPhase) => phaseCopy(STATES[phase], 'UTC');

  it('says the SPEC 6.1 line and main button for each phase', () => {
    expect(copy('none').line).toBe('You have no plan yet. Try any app free for 14 days, 30 with the WMS.');
    expect(copy('none').primary.label).toBe('Start free trial');
    expect(copy('trial').line).toBe('Free trial. 9 days left. Ends Dec 2, 2026.');
    expect(copy('trial').primary.label).toBe('Pick a plan');
    expect(copy('trial').others.map((action) => action.label)).toEqual(['Change trial apps']);
    expect(copy('trial_ended').line).toBe(
      'Your free trial ended on Nov 22, 2026. Your apps are view only. Your data is safe.',
    );
    expect(copy('trial_ended').primary.label).toBe('Pick a plan');
    expect(copy('active').line).toBe('Your plan is active.');
    expect(copy('active').primary.label).toBe('Change plan');
    expect(copy('active').others.map((action) => action.label)).toEqual(['Update card', 'Cancel plan']);
    expect(copy('past_due').line).toBe(
      'We could not charge your Visa ending 4242 for $1,525.00. We will try again on Nov 25.',
    );
    expect(copy('past_due').primary.label).toBe('Update card');
    // Cancel is offered while a payment is late too. The cancel page says what it does then.
    expect(copy('past_due').others.map((action) => action.label)).toEqual(['Pay now', 'Cancel plan']);
    expect(copy('unpaid').line).toBe('Your payment is late, so your apps are view only.');
    expect(copy('unpaid').others.map((action) => action.label)).toEqual(['Pay now', 'Cancel plan']);
    expect(copy('cancel_scheduled').line).toBe(
      'Your plan ends on Dec 23, 2026. You keep everything until then.',
    );
    expect(copy('cancel_scheduled').primary.label).toBe('Keep my plan');
    expect(copy('pause_scheduled').line).toBe(
      'Your plan pauses on Dec 23, 2026 and starts again on Feb 22, 2027.',
    );
    expect(copy('pause_scheduled').primary.label).toBe('Undo pause');
    expect(copy('paused').line).toBe('Your plan is paused. It starts again on Jan 21, 2027.');
    expect(copy('paused').primary.label).toBe('Start again now');
    expect(copy('ended').line).toBe(
      'Your plan ended on Nov 20, 2026. Your apps are view only. Your data is safe.',
    );
    expect(copy('ended').primary.label).toBe('Pick a plan');
  });

  it('shows a saved card during the trial as a trial with a first payment date', () => {
    const withCard = state({
      account: trialAccount(9),
      subscription: subscription({ status: 'trialing', trialEnd: days(9), currentPeriodEnd: days(9) }),
      entitlements: paidRows(),
    });
    const words = phaseCopy(withCard, 'UTC');
    expect(words.line).toBe('Free trial. Your first payment is on Dec 2, 2026.');
    expect(words.badge.label).toBe('Free trial');
    expect(words.primary.label).toBe('Change plan');
    expect(nextChargeCopy(withCard, 'UTC')).toEqual({
      headline: 'Dec 2, 2026',
      detail: '$1,525.00 to your Visa ending 4242.',
    });
  });

  it('offers a plan, not a second trial, to an org that already had one', () => {
    const used = state({ account: { cart: null, trialStartedAt: days(-60), trialEndsAt: null } });
    expect(used.phase).toBe('none');
    expect(phaseCopy(used, 'UTC').primary.label).toBe('Pick a plan');
  });

  it('never uses a dash, a double dash or a long sentence', () => {
    for (const built of Object.values(STATES)) {
      const lines = [
        phaseCopy(built, 'UTC').line,
        memberLine(built, 'Northwind Robotics', 'UTC'),
        ...Object.values(nextChargeCopy(built, 'UTC')),
      ];
      for (const line of lines) {
        expect(line).not.toMatch(/[–—]|--/);
        for (const sentence of line.split(/(?<=\.)\s+/))
          expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
      }
    }
  });
});

describe('with every app open (the allow all switch), nothing says "view only" (review round 4)', () => {
  const open = { appsOpen: true } as const;

  it('billing home never claims view only while the apps are open', () => {
    for (const [phase, built] of Object.entries(STATES)) {
      const words = phaseCopy(built, 'UTC', open);
      const lines = [
        words.line,
        words.badge.label,
        memberLine(built, 'Northwind Robotics', 'UTC', open),
        ...Object.values(nextChargeCopy(built, 'UTC', open)),
      ];
      for (const line of lines) expect(line, phase).not.toMatch(/view only/i);
    }
  });

  it('says the same facts, less the claim', () => {
    expect(phaseCopy(STATES.trial_ended, 'UTC', open).line).toBe(
      'Your free trial ended on Nov 22, 2026. Your data is safe.',
    );
    expect(phaseCopy(STATES.unpaid, 'UTC', open).line).toBe('Your payment is late.');
    expect(phaseCopy(STATES.unpaid, 'UTC', open).badge).toEqual({ label: 'Payment late', tone: 'danger' });
    expect(phaseCopy(STATES.ended, 'UTC', open).line).toMatch(
      /^Your plan ended on .+\. Your data is safe\.$/,
    );
    expect(nextChargeCopy(STATES.unpaid, 'UTC', open).detail).toBe(
      '$1,525.00 is late. Pay now to keep your apps open.',
    );
    expect(memberLine(STATES.unpaid, 'Northwind Robotics', 'UTC', open)).toBe(
      'A payment for Northwind Robotics is late.',
    );
    expect(memberLine(STATES.paused, 'Northwind Robotics', 'UTC', open)).not.toContain('view only');
  });

  it('the buttons do not change, and without the switch the words are as before', () => {
    for (const built of Object.values(STATES)) {
      expect(phaseCopy(built, 'UTC', open).primary).toEqual(phaseCopy(built, 'UTC').primary);
      expect(phaseCopy(built, 'UTC', { appsOpen: false })).toEqual(phaseCopy(built, 'UTC'));
    }
    expect(phaseCopy(STATES.unpaid, 'UTC').badge.label).toBe('View only');
    expect(phaseCopy(STATES.trial_ended, 'UTC').line).toBe(
      'Your free trial ended on Nov 22, 2026. Your apps are view only. Your data is safe.',
    );
  });

  it('keeps the copy rules', () => {
    for (const built of Object.values(STATES)) {
      const lines = [
        phaseCopy(built, 'UTC', open).line,
        memberLine(built, 'Northwind Robotics', 'UTC', open),
        ...Object.values(nextChargeCopy(built, 'UTC', open)),
      ];
      for (const line of lines) {
        expect(line).not.toMatch(/[–—]|--/);
        expect(line).not.toMatch(/\s{2,}|\s\./);
        for (const sentence of line.split(/(?<=\.)\s+/))
          expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
      }
    }
  });
});

describe('memberLine', () => {
  it('names the organization and the date, and never an amount', () => {
    expect(memberLine(STATES.trial, 'Northwind Robotics', 'UTC')).toBe(
      'Northwind Robotics is on a free trial that ends Dec 2, 2026.',
    );
    for (const built of Object.values(STATES))
      expect(memberLine(built, 'Northwind Robotics', 'UTC')).not.toContain('$');
  });
});

describe('nextChargeCopy', () => {
  it('matches the phase', () => {
    expect(nextChargeCopy(STATES.trial, 'UTC')).toEqual({
      headline: 'No charge planned',
      detail: 'Pick a plan to keep your apps after Dec 2.',
    });
    expect(nextChargeCopy(STATES.active, 'UTC')).toEqual({
      headline: 'Dec 23, 2026',
      detail: '$1,525.00 to your Visa ending 4242.',
    });
    expect(nextChargeCopy(STATES.past_due, 'UTC').headline).toBe('Nov 25, 2026');
    expect(nextChargeCopy(STATES.past_due, 'UTC').detail).toBe(
      'We will try $1,525.00 again. Your apps stay open until Nov 29.',
    );
    expect(nextChargeCopy(STATES.cancel_scheduled, 'UTC').headline).toBe('No more charges');
    expect(nextChargeCopy(STATES.paused, 'UTC').detail).toBe('No bills while paused. Then $1,525.00.');
    expect(nextChargeCopy(STATES.ended, 'UTC').headline).toBe('No charge planned');
  });
});

describe('format helpers', () => {
  it('describe a card', () => {
    expect(cardLabel(VISA)).toBe('Visa ending 4242');
    expect(cardExpiry(VISA)).toBe('08/28');
    expect(cardLabel(null)).toBe('card');
  });

  it('name a change the way the confirm panel shows it', () => {
    expect(describeChange(CART, { ...CART, seats: 6 })).toBe('Add 1 seat');
    expect(describeChange(CART, { ...CART, seats: 3 })).toBe('Remove 2 seats');
    expect(describeChange(CART, { ...CART, products: ['crm', 'wms', 'pulse'] })).toBe('Add Pulse');
    expect(describeChange(CART, { ...CART, products: ['crm'], interval: 'yearly' })).toBe(
      'Remove WMS and switch to yearly',
    );
    expect(describeChange(CART, { ...CART, warehouses: 2, seats: 6, interval: 'yearly' })).toBe(
      'Add 1 seat, add 1 warehouse and switch to yearly',
    );
    expect(describeChange(CART, CART)).toBe('No change');
  });

  it('compare selections by what is billed', () => {
    expect(sameSelection(CART, { ...CART })).toBe(true);
    expect(sameSelection(CART, { ...CART, seats: 6 })).toBe(false);
    // Seats do not change a WMS only plan, so a different seat number is the same plan.
    const wmsOnly: PlanSelection = { ...CART, products: ['wms'] };
    expect(sameSelection(wmsOnly, { ...wmsOnly, seats: 40 })).toBe(true);
  });

  it('price an added app from two quotes, bundle discount included', () => {
    // CRM 5 seats alone is $245. CRM stays the largest app ($245 against $169), so it keeps its full
    // price and only Pulse gets 20% off: adds $135.20.
    expect(addAppDeltaCents({ ...CART, products: ['crm'] }, 'pulse')).toBe(13520);
    // CRM 5 alone is $245. The WMS ($1,329) becomes the largest and pays full price, and CRM drops to
    // 5 x $39.20 = $196: $1,525 - $245 = $1,280.
    expect(addAppDeltaCents({ ...CART, products: ['crm'] }, 'wms')).toBe(128000);
    // In a bundle already (the WMS is the largest), Projects for 5 seats adds 5 x $17.60 = $88.
    expect(addAppDeltaCents(CART, 'projects')).toBe(8800);
    // CRM is not the largest in CART, so one seat is its bundle price, $39.20.
    expect(oneSeatSavingCents(CART)).toBe(3920);
    // CRM alone pays full price: one seat is $49.
    expect(oneSeatSavingCents({ ...CART, products: ['crm'] })).toBe(4900);
    expect(oneSeatSavingCents({ ...CART, seats: 1 })).toBe(0);
  });

  it('say what adding an app does, in each phase', () => {
    // The trial is 14 days, 30 with the WMS.
    expect(addAppPriceNote(STATES.none, 'crm')).toBe('Free for 14 days. No card needed.');
    expect(addAppPriceNote(STATES.none, 'wms')).toBe('Free for 30 days. No card needed.');
    // Projects 5 x $17.60 = $88 (the WMS is the largest).
    expect(addAppPriceNote(STATES.trial, 'projects')).toBe(
      'Free during your trial. Then adds $88.00 per month.',
    );
    // Pulse at its bundle price, $169 x 0.8 = $135.20.
    expect(addAppPriceNote(STATES.active, 'pulse')).toBe('Adds $135.20 per month.');
    const crmOnly = state({
      // CRM 5 x $49 = $245, alone so no bundle.
      subscription: subscription({
        items: [{ product: 'crm', quantity: 5, unitCents: 4900 }],
        recurringCents: 24500,
      }),
      entitlements: {
        ...noRows(),
        crm: { status: 'active', source: 'stripe', periodEnd: days(30), access: 'full' },
      },
    });
    // CRM stays the largest, Pulse gets 20% off: $135.20.
    expect(addAppPriceNote(crmOnly, 'pulse')).toBe('Adds $135.20 per month with the bundle discount.');
    // The WMS becomes the largest at $1,329 and CRM drops to $196: $1,525 - $245 = $1,280.
    expect(addAppPriceNote(crmOnly, 'wms')).toBe('Adds $1,280.00 per month with the bundle discount.');
    // Crew at its bundle price, $7 x 0.8 = $5.60 (5 x $7 = $35 is smaller than CRM's $245).
    expect(addAppPriceNote(crmOnly, 'crew')).toBe(
      'Adds $5.60 per person each month with the bundle discount, 5 people minimum.',
    );
    expect(addAppPriceNote(STATES.trial, 'crew')).toBe(
      'Free during your trial. Then adds $5.60 per person each month, 5 people minimum.',
    );
  });

  it('price and name Crew by the people on the floor', () => {
    const crew: PlanSelection = { ...CART, products: ['crm', 'crew'], people: 12 };
    expect(usesPeople(crew)).toBe(true);
    expect(usesPeople(CART)).toBe(false);
    expect(describeChange(crew, { ...crew, people: 15 })).toBe('Add 3 people');
    expect(describeChange(crew, { ...crew, people: 11 })).toBe('Remove 1 person');
    expect(sameSelection(crew, { ...crew, people: 13 })).toBe(false);
    // People do not change a plan without Crew.
    expect(sameSelection(CART, { ...CART, people: 40 })).toBe(true);
    // In a bundle (CRM $245 is larger than Crew 12 x $7 = $84), one person on the floor is $5.60 a month.
    expect(onePersonSavingCents(crew)).toBe(560);
    expect(onePersonSavingCents({ ...crew, people: 1 })).toBe(0);
    // Crew pays for at least 5 people, so going from 5 to 4 saves nothing.
    expect(onePersonSavingCents({ ...crew, people: 5 })).toBe(0);
  });

  it('name the flat price apps and the seats they cover', () => {
    expect(flatSeatApps({ ...CART, products: ['pulse'] })).toEqual({
      products: ['pulse'],
      names: 'Pulse',
      seats: 5,
      covers: 'covers',
    });
    expect(flatSeatApps({ ...CART, products: ['ledger'] })).toMatchObject({
      names: 'Ledger',
      seats: 5,
      covers: 'covers',
    });
    expect(flatSeatApps({ ...CART, products: ['pulse', 'ledger'] })).toMatchObject({
      names: 'Pulse and Ledger',
      seats: 5,
      covers: 'cover',
    });
    expect(flatSeatApps(CART).products).toHaveLength(0);
    expect(showsSeats({ ...CART, products: ['ledger'] })).toBe(true);
    expect(showsSeats({ ...CART, products: ['crew'] })).toBe(false);
  });

  it('add calendar months the way the gateway does', () => {
    expect(addMonthsUtc(new Date('2026-01-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonthsUtc(new Date('2026-11-23T10:00:00Z'), 12).toISOString()).toBe('2027-11-23T10:00:00.000Z');
  });

  it('keep the catalog as the only source of products', () => {
    expect(PRODUCT_IDS).toHaveLength(6);
    expect(DEFAULT_SELECTION.products).toHaveLength(0);
  });
});

describe('invoice words', () => {
  const line = {
    description: 'KitStak CRM',
    product: 'crm' as const,
    quantity: 5,
    unitCents: 2320,
    amountCents: 11600,
    proration: false,
  };
  it('name what an invoice was for', () => {
    const month = { periodStart: days(0), periodEnd: days(30), lines: [line] };
    expect(invoiceTitle({ ...month, billingReason: 'subscription_cycle' })).toBe('Monthly plan');
    expect(invoiceTitle({ ...month, billingReason: 'subscription_create' })).toBe(
      'Monthly plan, first payment',
    );
    expect(invoiceTitle({ ...month, periodEnd: days(365), billingReason: 'subscription_cycle' })).toBe(
      'Yearly plan',
    );
    expect(invoiceTitle({ ...month, billingReason: 'subscription_update' })).toBe('Plan change');
    expect(invoiceTitle({ ...month, billingReason: null, lines: [{ ...line, proration: true }] })).toBe(
      'Plan change',
    );
  });
  it('map gateway statuses to three plain words', () => {
    expect(invoiceStatus({ status: 'paid' }).label).toBe('Paid');
    expect(invoiceStatus({ status: 'open' }).label).toBe('Due');
    expect(invoiceStatus({ status: 'void' }).label).toBe('Void');
  });
  // Real Stripe makes an invoice with a total below zero when a plan gets smaller (found on the sandbox run).
  it('an invoice with a total below zero is a credit, never "paid with the card"', () => {
    const credit = {
      status: 'paid' as const,
      totalCents: -2803,
      paidAt: new Date('2026-11-24T22:30:00.000Z'),
      paymentMethodLast4: '4242',
    };
    expect(isCreditInvoice(credit)).toBe(true);
    expect(invoiceStatus(credit)).toEqual({ label: 'Credit', tone: 'success' });
    const words = { day: () => 'Nov 24, 2026', money: (cents: number) => `$${(cents / 100).toFixed(2)}` };
    expect(invoiceOutcomeLine(credit, words)).toBe(
      'This is a credit of $28.03 for a plan change. Nothing was charged. It comes off your next bills.',
    );
    // A normal paid invoice keeps its sentence.
    const paid = { ...credit, totalCents: 5800 };
    expect(isCreditInvoice(paid)).toBe(false);
    expect(invoiceStatus(paid).label).toBe('Paid');
    expect(invoiceOutcomeLine(paid, words)).toBe('Paid on Nov 24, 2026 with the card ending 4242.');
    expect(invoiceOutcomeLine({ ...paid, paymentMethodLast4: null }, words)).toBe('Paid on Nov 24, 2026.');
    expect(invoiceOutcomeLine({ ...paid, status: 'open' }, words)).toBe(
      'This invoice is not paid yet. Go to Billing to pay it or to update your card.',
    );
    expect(invoiceOutcomeLine({ ...paid, status: 'void' }, words)).toBe(
      'This invoice was canceled. Nothing is owed on it.',
    );
    // A bill of $0.00 that credit paid in full is a paid bill, not a credit.
    expect(invoiceStatus({ status: 'paid', totalCents: 0 }).label).toBe('Paid');
  });
});

/* ===== review round 3 ===== */

describe('a cancel that is set shows on billing home in every phase', () => {
  const lateRows = (): Record<ProductId, PlanEntitlementInput | null> => ({
    ...noRows(),
    crm: { status: 'past_due', source: 'stripe', periodEnd: days(-9), access: 'read_only' },
    wms: { status: 'past_due', source: 'stripe', periodEnd: days(-9), access: 'read_only' },
  });

  it('view only and set to end: the end date, "Keep my plan", and never a second "Cancel plan"', () => {
    // The state the review found in the database: past_due, cancel_at_period_end true, a bill open.
    const late = state({
      subscription: subscription({
        status: 'past_due',
        pastDueSince: days(-9),
        amountDueCents: 34880,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: days(21),
      }),
      entitlements: lateRows(),
    });
    expect(late.phase).toBe('unpaid');
    const copy = phaseCopy(late, 'UTC');
    expect(copy.line).toBe(
      'Your payment is late, so your apps are view only. It is set to end on Dec 14, 2026.',
    );
    expect(copy.primary.label).toBe('Update card');
    expect(copy.others.map((action) => action.label)).toEqual(['Pay now', 'Keep my plan']);
    expect([copy.primary, ...copy.others].map((action) => action.id)).not.toContain('cancel');
  });

  it('payment due and set to end, and paused and set to end', () => {
    const due = phaseCopy(
      state({
        subscription: subscription({
          status: 'past_due',
          pastDueSince: days(-1),
          amountDueCents: 34880,
          nextPaymentAttempt: days(2),
          cancelAtPeriodEnd: true,
        }),
        entitlements: paidRows(),
      }),
      'UTC',
    );
    expect(due.line).toBe(
      'We could not charge your Visa ending 4242 for $348.80. We will try again on Nov 25. It is set to end on Dec 23, 2026.',
    );
    expect(due.others.map((action) => action.label)).toEqual(['Pay now', 'Keep my plan']);

    const paused = phaseCopy(
      state({
        subscription: subscription({
          pauseStartsAt: days(-2),
          pauseResumesAt: days(59),
          cancelAtPeriodEnd: true,
        }),
        entitlements: paidRows(),
      }),
      'UTC',
    );
    expect(paused.primary.label).toBe('Start again now');
    expect(paused.others.map((action) => action.label)).toEqual(['Keep my plan']);
    expect(paused.line).toBe(
      'Your plan is paused. It starts again on Jan 21, 2027. It is set to end on Dec 23, 2026.',
    );
  });

  it('with no cancel set nothing changes, and the plain "ending" phase keeps its one button', () => {
    expect(phaseCopy(STATES.unpaid, 'UTC').others.map((action) => action.label)).toEqual([
      'Pay now',
      'Cancel plan',
    ]);
    expect(phaseCopy(STATES.paused, 'UTC').others.map((action) => action.label)).toEqual(['Cancel plan']);
    const ending = phaseCopy(STATES.cancel_scheduled, 'UTC');
    expect(ending.primary.label).toBe('Keep my plan');
    expect(ending.others).toEqual([]);
    expect(ending.line).toBe('Your plan ends on Dec 23, 2026. You keep everything until then.');
  });
});

describe('billing home says why a plan ended', () => {
  const ended = (over: Partial<PlanSubscriptionInput>) =>
    phaseCopy(
      state({
        subscription: subscription({ status: 'canceled', endedAt: days(-3), ...over }),
        entitlements: paidRows(),
      }),
      'UTC',
    );

  it('the gateway gave up, the customer canceled with a bill open, and the plain end', () => {
    expect(ended({ endedReason: 'payment_failed', endedAmountCents: 16400, endedAttempts: 4 }).line).toBe(
      'We could not collect $164.00 after 4 tries, so your plan ended on Nov 20, 2026. Your apps are view only. Your data is safe.',
    );
    expect(ended({ endedReason: 'canceled_unpaid', endedAmountCents: 34880 }).line).toBe(
      'You canceled, so your plan ended on Nov 20, 2026. We did not charge the $348.80. Your apps are view only. Your data is safe.',
    );
    expect(ended({ endedReason: 'canceled' }).line).toBe(
      'Your plan ended on Nov 20, 2026. Your apps are view only. Your data is safe.',
    );
    expect(ended({}).primary.label).toBe('Pick a plan');
  });
});
