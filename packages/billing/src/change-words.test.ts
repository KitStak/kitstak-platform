/** The sentences of the confirm panel: every amount named adds up to what is due or to the credit. */
import { describe, expect, it } from 'vitest';
import type { PlanSelection, ProductId } from './catalog';
import { bundleChangeNote, changeWords, STARTED_DAY_RULE, type ChangeWordsInput } from './change-words';
import { quote } from './quote';

const base: ChangeWordsInput = {
  dueTodayCents: 0,
  creditCents: 0,
  creditAppliedCents: 0,
  taxCents: 0,
  lines: [],
  daysLeft: 15,
  direction: 'charge',
  fromInterval: 'monthly',
  toInterval: 'monthly',
};
const part = (amountCents: number) => ({ amountCents, proration: true });
const whole = (amountCents: number) => ({ amountCents, proration: false });

/** Every dollar amount in a sentence, in cents, in order. */
function amounts(text: string): number[] {
  return [...text.matchAll(/\$([\d,]+\.\d\d)/g)].map((match) =>
    Math.round(Number(match[1]!.replace(/,/g, '')) * 100),
  );
}

describe('changeWords', () => {
  it('adding a seat: the days the charge is for', () => {
    const words = changeWords({ ...base, dueTodayCents: 1160, lines: [part(1160)] });
    expect(words).toMatchObject({
      dueTodayNote: 'For the 15 days left in this period.',
      creditNote: null,
      bundleNote: null,
      bundleNoteTone: null,
    });
  });

  it('removing a seat: the credit says it is for full days only, and why', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 14,
      creditCents: 1083,
      lines: [part(-1083)],
    });
    expect(words.dueTodayNote).toBe('Nothing to pay now.');
    expect(words.creditNote).toBe(`That is for the 14 full days left in this period. ${STARTED_DAY_RULE}`);
  });

  it('one full day left reads "1 full day"', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 1,
      creditCents: 77,
      lines: [part(-77)],
    });
    expect(words.creditNote).toContain('the 1 full day left');
  });

  it('removing a seat with less than one full day left: no credit, and the reason', () => {
    const words = changeWords({ ...base, direction: 'credit', daysLeft: 0 });
    expect(words).toMatchObject({
      dueTodayNote:
        'Nothing to pay now. Less than one full day is left in this period, so there is no credit.',
      creditNote: null,
    });
  });

  it('monthly to yearly: a full year, less the unused part of the month', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 29,
      toInterval: 'yearly',
      dueTodayCents: 147900 - 14017,
      lines: [part(-14017), whole(147900)],
    });
    expect(words.dueTodayNote).toBe(
      '$1,479.00 for the next year. Less $140.17 for the 29 full days left on your monthly plan.',
    );
    const [year, back] = amounts(words.dueTodayNote);
    expect(year! - back!).toBe(133883);
  });

  it('monthly to yearly with credit on the account (the case the review found): the three amounts add up to what is due', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 29,
      toInterval: 'yearly',
      dueTodayCents: 888,
      creditAppliedCents: 132995,
      lines: [part(-14017), whole(147900), whole(-132995)],
    });
    expect(words.dueTodayNote).toBe(
      '$1,479.00 for the next year. Less $140.17 for the 29 full days left on your monthly plan. Less $1,329.95 from your credit.',
    );
    const [year, back, credit] = amounts(words.dueTodayNote);
    expect(year! - back! - credit!).toBe(888);
    // The old sentence called the net amount the price "for the 30 days left". It is gone.
    expect(words.dueTodayNote).not.toContain('days left in this period');
  });

  it('monthly to yearly paid in full from credit', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 29,
      toInterval: 'yearly',
      dueTodayCents: 0,
      creditAppliedCents: 133883,
      lines: [part(-14017), whole(147900)],
    });
    const [year, back, credit] = amounts(words.dueTodayNote);
    expect(year! - back! - credit!).toBe(0);
  });

  it('yearly to monthly: the credit is the unused year less the next month', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 300,
      fromInterval: 'yearly',
      creditCents: 121562 - 14500,
      lines: [part(-121562), whole(14500)],
    });
    expect(words.dueTodayNote).toBe('Nothing to pay now.');
    expect(words.creditNote).toBe(
      `That is $1,215.62 for the 300 full days left on your yearly plan, less $145.00 for the next month. ${STARTED_DAY_RULE}`,
    );
    const [unused, month] = amounts(words.creditNote!);
    expect(unused! - month!).toBe(121562 - 14500);
  });

  it('adding with credit on the account: partly and fully paid from credit', () => {
    expect(
      changeWords({ ...base, dueTodayCents: 600, creditAppliedCents: 560, lines: [part(1160)] }).dueTodayNote,
    ).toBe('$11.60 for the 15 days left in this period, less $5.60 paid from your credit.');
    expect(
      changeWords({ ...base, dueTodayCents: 0, creditAppliedCents: 1160, lines: [part(1160)] }).dueTodayNote,
    ).toBe('$11.60 for the 15 days left in this period. Paid from your credit.');
  });

  it('an app swapped for a dearer one: what is added, less what is taken off', () => {
    const words = changeWords({ ...base, dueTodayCents: 5000, lines: [part(-10000), part(15000)] });
    expect(words.dueTodayNote).toBe(
      '$150.00 for the 15 days left in this period. Less $100.00 for what you take off.',
    );
  });

  it('an app swapped for a cheaper one: the credit names both sides', () => {
    const words = changeWords({
      ...base,
      direction: 'credit',
      daysLeft: 14,
      creditCents: 4000,
      lines: [part(-10000), part(6000)],
    });
    expect(words.creditNote).toBe(
      `That is $100.00 for the 14 full days left of what you take off, less $60.00 for what you add. ${STARTED_DAY_RULE}`,
    );
  });

  it('sales tax is named when there is some', () => {
    const words = changeWords({
      ...base,
      toInterval: 'yearly',
      direction: 'credit',
      daysLeft: 10,
      dueTodayCents: 100000 - 2000 + 8000,
      taxCents: 8000,
      lines: [part(-2000), whole(100000)],
    });
    expect(words.dueTodayNote).toBe(
      '$1,000.00 for the next year. Less $20.00 for the 10 full days left on your monthly plan. Plus $80.00 sales tax.',
    );
  });

  it('numbers that would not add up are never shown: a plain sentence instead', () => {
    const words = changeWords({ ...base, dueTodayCents: 999, lines: [part(1160)] });
    expect(amounts(words.dueTodayNote)).toEqual([]);
    expect(words.dueTodayNote).toBe('This is the price of the change for the time left in this period.');
  });

  it('inside a free trial nothing is prorated', () => {
    expect(changeWords({ ...base, daysLeft: null })).toMatchObject({
      dueTodayNote: 'Nothing to pay now.',
      creditNote: null,
    });
  });
});

/* ===== review round 3: a change that starts or ends the bundle discount names it ===== */

const plan = (products: ProductId[], seats = 5, warehouses = 1, people = 1): PlanSelection => ({
  products,
  seats,
  warehouses,
  people,
  interval: 'monthly',
});
const line = (product: ProductId, amountCents: number) => ({ product, amountCents, proration: true });
const between = (before: PlanSelection, after: PlanSelection) => ({
  before,
  after,
  beforeRecurringCents: quote(before).totalCents,
  afterRecurringCents: quote(after).totalCents,
});

describe('a change that ends the bundle discount', () => {
  // The bundle rule of 2026-12-07: every app but the largest line (the anchor) gets 20% off. So the
  // app that stays only changes price when the app that comes off was the anchor.
  it('removing Pulse from CRM (3 users), where Pulse is the largest app: a credit, and the words say why the CRM costs more', () => {
    const before = plan(['crm', 'pulse'], 3);
    const after = plan(['crm'], 3);
    // Pulse $169 is larger than CRM 3 x $49 = $147, so Pulse is the anchor and the CRM is at $39.20.
    // Before: 3 x $39.20 + $169 = $286.60. After: 3 x $49 = $147.
    expect(quote(before).totalCents).toBe(28660);
    expect(quote(after).totalCents).toBe(14700);
    // The lines the gateway gives for 22 of 30 days: the CRM at the old price back (11760 x 22/30 = 8624),
    // at the new price on (14700 x 22/30 = 10780), and Pulse back (16900 x 22/30 = 12393).
    // Credit: 12393 - (10780 - 8624) = 12393 - 2156 = 10237.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 22,
      direction: 'credit',
      creditCents: 10237,
      lines: [line('crm', -8624), line('crm', 10780), line('pulse', -12393)],
    });
    expect(words.bundleNote).toBe(
      'Removing Pulse ends your 20% bundle discount. Your CRM goes from $39.20 to $49 per user. Your plan goes from $286.60 to $147.00 per month.',
    );
    expect(words.bundleNoteTone).toBe('warning');
    expect(words.dueTodayNote).toBe('Nothing to pay now.');
    expect(words.creditNote).toBe(
      `That is $123.93 back for Pulse, for the 22 full days left. Your CRM goes from $39.20 to $49 per user, because the bundle discount needs 2 apps. That takes $21.56 off the credit. ${STARTED_DAY_RULE}`,
    );
    // The two amounts of the sentence leave exactly the credit.
    const [back, , less] = amounts(words.creditNote!);
    expect(back! - less!).toBe(10237);
    expect(words.creditNote).not.toContain('what you add');
  });

  it('with the anchor rule taking an app off never raises the bill, so "costs less" is never said', () => {
    // The app that stays gains at most 20% of its own price, and the app that came off was at least as large.
    for (const [products, seats, warehouses, people] of [
      [['crm', 'pulse'], 3, 1, 1],
      [['crm', 'pulse'], 7, 1, 1],
      [['crm', 'wms'], 30, 1, 1],
      [['pulse', 'crew'], 1, 1, 24],
      [['projects', 'ledger'], 7, 1, 1],
    ] as const) {
      const before = plan([...products], seats, warehouses, people);
      for (const kept of products) {
        const after = plan([kept], seats, warehouses, people);
        expect(quote(after).totalCents).toBeLessThan(quote(before).totalCents);
        expect(bundleChangeNote(between(before, after))?.text ?? '').not.toContain('costs less');
      }
    }
  });

  it('removing Pulse from CRM (7 users), where the CRM is the largest app: the CRM keeps its price and only Pulse comes off', () => {
    const before = plan(['crm', 'pulse'], 7);
    const after = plan(['crm'], 7);
    // CRM 7 x $49 = $343 is larger than Pulse $169, so the CRM is the anchor and keeps $49.
    // Before: $343 + $135.20 = $478.20. After: $343.
    expect(quote(before).totalCents).toBe(47820);
    expect(quote(after).totalCents).toBe(34300);
    // Only Pulse comes back: 13520 x 22/30 = 9915.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 22,
      direction: 'credit',
      creditCents: 9915,
      lines: [line('pulse', -9915)],
    });
    expect(words.bundleNote).toBe(
      'Removing Pulse ends your 20% bundle discount. Your plan goes from $478.20 to $343.00 per month.',
    );
    expect(words.bundleNote).not.toContain('Your CRM goes');
    expect(words.creditNote).toBe(`That is for the 22 full days left in this period. ${STARTED_DAY_RULE}`);
  });

  it('removing WMS from CRM (5 users) and WMS: the credit names the app that came off and the CRM price', () => {
    const before = plan(['crm', 'wms'], 5);
    const after = plan(['crm'], 5);
    // WMS $1,329 is the anchor; CRM 5 x $39.20 = $196. Before $1,525.00, after 5 x $49 = $245.00.
    // 22 days: CRM back 19600 x 22/30 = 14373, CRM on 24500 x 22/30 = 17967, WMS back 132900 x 22/30 = 97460.
    // Credit: 97460 - (17967 - 14373) = 97460 - 3594 = 93866.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 22,
      direction: 'credit',
      creditCents: 93866,
      lines: [line('crm', -14373), line('crm', 17967), line('wms', -97460)],
    });
    expect(words.dueTodayNote).toBe('Nothing to pay now.');
    expect(words.creditNote).toBe(
      `That is $974.60 back for WMS, for the 22 full days left. Your CRM goes from $39.20 to $49 per user, because the bundle discount needs 2 apps. That takes $35.94 off the credit. ${STARTED_DAY_RULE}`,
    );
    const [back, , less] = amounts(words.creditNote!);
    expect(back! - less!).toBe(93866);
    expect(words.creditNote).not.toContain('what you add');
    // The plan gets cheaper here, so the warning names the new price and does not say "costs less".
    expect(words.bundleNote).toBe(
      'Removing WMS ends your 20% bundle discount. Your CRM goes from $39.20 to $49 per user. Your plan goes from $1,525.00 to $245.00 per month.',
    );
  });

  it('removing two apps at once names both', () => {
    const before = plan(['crm', 'wms', 'pulse'], 5);
    const after = plan(['crm'], 5);
    // WMS is the anchor; CRM 5 x $39.20 and Pulse $135.20 are bundled. 14 days:
    // CRM back 19600 x 14/30 = 9147, CRM on 24500 x 14/30 = 11433, WMS back 132900 x 14/30 = 62020,
    // Pulse back 13520 x 14/30 = 6309. Back 62020 + 6309 = 68329, more 11433 - 9147 = 2286, credit 66043.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 14,
      direction: 'credit',
      creditCents: 66043,
      lines: [line('crm', -9147), line('crm', 11433), line('wms', -62020), line('pulse', -6309)],
    });
    expect(words.creditNote).toBe(
      `That is $683.29 back for WMS and Pulse, for the 14 full days left. Your CRM goes from $39.20 to $49 per user, because the bundle discount needs 2 apps. That takes $22.86 off the credit. ${STARTED_DAY_RULE}`,
    );
    expect(words.bundleNote).toContain('Removing WMS and Pulse ends your 20% bundle discount.');
    expect(words.creditNote).not.toContain('what you add');
  });

  it('a flat price app that stays is named with its own words', () => {
    // CRM 4 x $49 = $196 is larger than Pulse $169, so Pulse is bundled at $135.20.
    // Before: 4 x $49 + $135.20 = $331.20. After: Pulse alone $169.
    const before = plan(['crm', 'pulse'], 4);
    const after = plan(['pulse'], 4);
    const note = bundleChangeNote(between(before, after));
    expect(note).toEqual({
      text: 'Removing CRM ends your 20% bundle discount. Your Pulse goes from $135.20 to $169 per month. Your plan goes from $331.20 to $169.00 per month.',
      tone: 'warning',
    });
  });

  it('removing one of three apps keeps the discount: no warning and the plain credit sentence', () => {
    const before = plan(['crm', 'wms', 'pulse'], 5);
    const after = plan(['crm', 'wms'], 5);
    // Pulse at $135.20 back for 14 days: 13520 x 14/30 = 6309.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 14,
      direction: 'credit',
      creditCents: 6309,
      lines: [line('pulse', -6309)],
    });
    expect(words.bundleNote).toBeNull();
    expect(words.creditNote).toBe(`That is for the 14 full days left in this period. ${STARTED_DAY_RULE}`);
  });

  it('with a seat change in the same step the plain sentence is used, and it never says "what you add"', () => {
    const before = plan(['crm', 'wms'], 5);
    const after = plan(['crm'], 4);
    // 22 days: CRM 5 x $39.20 back (19600 x 22/30 = 14373), CRM 4 x $49 on (19600 x 22/30 = 14373),
    // WMS back (132900 x 22/30 = 97460). Credit 97460 + 14373 - 14373 = 97460.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 22,
      direction: 'credit',
      creditCents: 97460 + 14373 - 14373,
      lines: [line('crm', -14373), line('crm', 14373), line('wms', -97460)],
    });
    expect(words.creditNote).toBe(
      `$1,118.33 back for the 22 full days left at your old prices. Less $143.73 for the same days at your new prices. ${STARTED_DAY_RULE}`,
    );
    expect(words.creditNote).not.toContain('what you add');
    // Review round 5: no sentence is longer than 20 words.
    for (const sentence of (words.creditNote ?? '').split(/(?<=\.)\s+/))
      expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
  });

  it('adding an app and giving seats back names each amount for what it is (review round 5)', () => {
    // CRM and Projects with 7 seats (the bundle is on before and after), then Pulse on and 3 seats off.
    // The CRM stays the largest app (7 x $49 = $343 before, 4 x $49 = $196 after, both above Pulse $169),
    // so every app that stays keeps its price: CRM $49, Projects $17.60.
    const before = plan(['crm', 'projects'], 7);
    const after = plan(['crm', 'projects', 'pulse'], 4);
    // 29 days: CRM 3 x $49 back (14700 x 29/30 = 14210), Projects 3 x $17.60 back (5280 x 29/30 = 5104),
    // Pulse $135.20 on (13520 x 29/30 = 13069). Back 19314, credit 19314 - 13069 = 6245.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 29,
      direction: 'credit',
      creditCents: 19314 - 13069,
      lines: [line('crm', -14210), line('projects', -5104), line('pulse', 13069)],
    });
    expect(words.creditNote).toBe(
      `$193.14 back for 3 seats. $130.69 for Pulse. Both are for the 29 full days left. ${STARTED_DAY_RULE}`,
    );
    expect(words.creditNote).not.toContain('old prices');
    // The same change when the lines do not say which app they are for: the plain sentences.
    const unnamed = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 29,
      direction: 'credit',
      creditCents: 19314 - 13069,
      lines: [part(-19314), part(13069)],
    });
    expect(unnamed.creditNote).toBe(
      `$193.14 back for the 29 full days left at your old prices. Less $130.69 for the same days at your new prices. ${STARTED_DAY_RULE}`,
    );
  });

  it('adding an app that becomes the largest moves the discount, so the per seat words are not used', () => {
    // CRM and Projects with 5 seats, then Pulse on and 2 seats off: Pulse $169 is now larger than
    // CRM 3 x $49 = $147, so Pulse pays full price and the CRM drops to $39.20. A kept app changed price.
    const before = plan(['crm', 'projects'], 5);
    const after = plan(['crm', 'projects', 'pulse'], 3);
    expect(quote(after).bundleAnchor).toBe('pulse');
    // 29 days: CRM 5 x $49 back (24500 x 29/30 = 23683), CRM 3 x $39.20 on (11760 x 29/30 = 11368),
    // Projects 2 x $17.60 back (3520 x 29/30 = 3403), Pulse $169 on (16900 x 29/30 = 16337).
    // Unused 23683 + 3403 = 27086, part 11368 + 16337 = 27705: more than unused, so this is a charge of 619.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 29,
      direction: 'charge',
      dueTodayCents: 619,
      lines: [line('crm', -23683), line('crm', 11368), line('projects', -3403), line('pulse', 16337)],
    });
    expect(words.creditNote).toBeNull();
    expect(words.dueTodayNote).toBe(
      '$277.05 for the 29 days left in this period at your new prices. Less $270.86 for the same days at your old prices.',
    );
    expect(words.dueTodayNote).not.toContain('seats');
  });

  it('adding an app and giving Crew people back names the people (Crew launch)', () => {
    // Crew 50 people and Ledger, then Pulse on and 20 people off. Crew stays the largest app
    // (50 x $7 = $350 before, 30 x $7 = $210 after, both above $169), so Crew keeps $7 and Ledger keeps $135.20.
    const before = plan(['crew', 'ledger'], 1, 1, 50);
    const after = plan(['pulse', 'crew', 'ledger'], 1, 1, 30);
    // 29 days: Crew 20 x $7 back (14000 x 29/30 = 13533), Pulse $135.20 on (13520 x 29/30 = 13069). Credit 464.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 29,
      direction: 'credit',
      creditCents: 13533 - 13069,
      lines: [line('crew', -13533), line('pulse', 13069)],
    });
    expect(words.creditNote).toBe(
      `$135.33 back for 20 people. $130.69 for Pulse. Both are for the 29 full days left. ${STARTED_DAY_RULE}`,
    );
  });

  it('seats and people given back together are named in one list', () => {
    // CRM 7 seats and Crew 20, then Pulse on, 3 seats off and 1 person off. The CRM stays the largest app
    // (7 x $49 = $343, then 4 x $49 = $196), so the CRM keeps $49 and Crew keeps $5.60.
    const before = plan(['crm', 'crew'], 7, 1, 20);
    const after = plan(['crm', 'pulse', 'crew'], 4, 1, 19);
    // 29 days: CRM 3 x $49 back (14700 x 29/30 = 14210), Crew 1 x $5.60 back (560 x 29/30 = 541),
    // Pulse $135.20 on (13520 x 29/30 = 13069). Back 14751, credit 14751 - 13069 = 1682.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 29,
      direction: 'credit',
      creditCents: 14210 + 541 - 13069,
      lines: [line('crm', -14210), line('crew', -541), line('pulse', 13069)],
    });
    expect(words.creditNote).toBe(
      `$147.51 back for 3 seats and 1 person. $130.69 for Pulse. Both are for the 29 full days left. ${STARTED_DAY_RULE}`,
    );
  });

  it('amounts that would not add up fall back to a sentence with no wrong reason', () => {
    const before = plan(['crm', 'pulse'], 3);
    const after = plan(['crm'], 3);
    // The lines of the first test (credit 10237), with a credit that does not match them.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 22,
      direction: 'credit',
      creditCents: 999,
      lines: [line('crm', -8624), line('crm', 10780), line('pulse', -12393)],
    });
    expect(words.creditNote).toBe(`That is for the part of this period you did not use. ${STARTED_DAY_RULE}`);
    expect(amounts(words.creditNote!)).toEqual([]);
    expect(words.bundleNote).toContain('Removing Pulse ends your 20% bundle discount.');
  });
});

describe('a change that starts the bundle discount', () => {
  it('adding WMS to CRM (2 users): WMS is the largest app, so the CRM gets cheaper and the charge says so', () => {
    const before = plan(['crm'], 2);
    const after = plan(['crm', 'wms'], 2);
    // WMS $1,329 is larger than CRM 2 x $49 = $98, so WMS pays full price and the CRM drops to $39.20.
    // 15 days: CRM back 9800 x 15/30 = 4900, CRM on 7840 x 15/30 = 3920, WMS on 132900 x 15/30 = 66450.
    // Due: 66450 - (4900 - 3920) = 66450 - 980 = 65470.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 15,
      direction: 'charge',
      dueTodayCents: 65470,
      lines: [line('crm', -4900), line('crm', 3920), line('wms', 66450)],
    });
    expect(words.dueTodayNote).toBe(
      '$664.50 for WMS for the 15 days left in this period. Less $9.80, because your CRM goes from $49 to $39.20 per user with the bundle discount.',
    );
    const [cost, saved] = amounts(words.dueTodayNote);
    expect(cost! - saved!).toBe(65470);
    expect(words.bundleNote).toBe(
      'Adding WMS starts your 20% bundle discount. Your CRM goes from $49 to $39.20 per user.',
    );
    expect(words.bundleNoteTone).toBe('info');
  });

  it('adding Pulse to CRM (5 users): the CRM is the largest app and keeps its price, Pulse gets 20% off', () => {
    const before = plan(['crm'], 5);
    const after = plan(['crm', 'pulse'], 5);
    // CRM 5 x $49 = $245 is larger than Pulse $169: the CRM stays at $49 and Pulse is $135.20.
    // Before $245, after $245 + $135.20 = $380.20. Adding an app can no longer make the plan cheaper.
    expect(quote(before).totalCents).toBe(24500);
    expect(quote(after).totalCents).toBe(38020);
    // Only Pulse is charged: 13520 x 15/30 = 6760.
    const words = changeWords({
      ...base,
      ...between(before, after),
      daysLeft: 15,
      direction: 'charge',
      dueTodayCents: 6760,
      lines: [line('pulse', 6760)],
    });
    expect(words.dueTodayNote).toBe('For the 15 days left in this period.');
    expect(words.creditNote).toBeNull();
    expect(words.bundleNote).toBe('Adding Pulse starts your 20% bundle discount.');
    expect(words.bundleNote).not.toContain('Your CRM goes');
    expect(words.bundleNoteTone).toBe('info');
  });

  it('no bundle sentence when the discount does not change, or when the billing period changes too', () => {
    expect(bundleChangeNote(between(plan(['crm'], 5), plan(['crm'], 6)))).toBeNull();
    expect(bundleChangeNote(between(plan(['crm', 'wms'], 5), plan(['crm', 'wms', 'pulse'], 5)))).toBeNull();
    const yearly: PlanSelection = { ...plan(['crm'], 5), interval: 'yearly' };
    const monthlyBundle = plan(['crm', 'wms'], 5);
    expect(
      bundleChangeNote({
        before: monthlyBundle,
        after: yearly,
        beforeRecurringCents: quote(monthlyBundle).totalCents,
        afterRecurringCents: quote(yearly).totalCents,
      }),
    ).toBeNull();
  });
});
