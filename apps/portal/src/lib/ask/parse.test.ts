import { describe, expect, test } from 'vitest';
import { looksLikeQuestion, parseQuestion } from './parse';
import type { Day } from './period';

/** Wednesday 2 December 2026. */
const TODAY: Day = { year: 2026, month: 12, day: 2 };

describe('parseQuestion', () => {
  test('reads the kind of question, the name and the period', () => {
    expect(parseQuestion('What was our margin on Mahco last quarter?', TODAY)).toEqual({
      intent: 'pulse.profit',
      focus: 'margin',
      entityText: 'mahco',
      period: { from: '2026-07-01', to: '2026-09-30' },
      periodNamed: true,
    });
  });

  test.each([
    ['profit mahco', 'mahco'],
    ['mahco profit', 'mahco'],
    ['how much did we make on Acme Foods', 'acme foods'],
    ['how profitable is acme foods', 'acme foods'],
    ["what's our margin for Crane Co.", 'crane co'],
    ['show me the profit for customer bolt', 'bolt'],
    ['did we make money on bolt', 'bolt'],
  ])('finds the name in "%s"', (text, entity) => {
    expect(parseQuestion(text, TODAY)?.entityText).toBe(entity);
  });

  test('uses this month when the question names no period', () => {
    const parsed = parseQuestion('margin on mahco', TODAY);
    expect(parsed?.period).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(parsed?.periodNamed).toBe(false);
  });

  test('a question that names nobody is about the whole company', () => {
    expect(parseQuestion('what was our profit last month', TODAY)).toMatchObject({
      intent: 'pulse.profit',
      entityText: '',
      period: { from: '2026-11-01', to: '2026-11-30' },
    });
  });

  test('keeps a name that holds a small word', () => {
    expect(parseQuestion('margin on the home depot', TODAY)?.entityText).toBe('home depot');
    expect(parseQuestion('profit on made in oregon', TODAY)?.entityText).toBe('made in oregon');
  });

  test('gives null for text that asks nothing it knows', () => {
    expect(parseQuestion('mahco', TODAY)).toBeNull();
    expect(parseQuestion('invoices', TODAY)).toBeNull();
    expect(parseQuestion('', TODAY)).toBeNull();
    expect(parseQuestion(42, TODAY)).toBeNull();
  });

  test('does not read a trigger word inside another word', () => {
    expect(parseQuestion('nonprofit alliance', TODAY)).toBeNull();
    expect(parseQuestion('marginal foods', TODAY)).toBeNull();
  });

  test('gives null for text longer than a question', () => {
    expect(parseQuestion(`profit ${'a'.repeat(300)}`, TODAY)).toBeNull();
  });
});

describe('looksLikeQuestion', () => {
  test('knows a question by its first word or its question mark', () => {
    expect(looksLikeQuestion('how many pallets do we have')).toBe(true);
    expect(looksLikeQuestion('What is in stock')).toBe(true);
    expect(looksLikeQuestion('open invoices for mahco?')).toBe(true);
  });

  test('a name or a short word is not a question', () => {
    expect(looksLikeQuestion('mahco')).toBe(false);
    expect(looksLikeQuestion('white castle')).toBe(false);
    expect(looksLikeQuestion('who?')).toBe(false);
    expect(looksLikeQuestion('howard foods')).toBe(false);
  });
});

describe('the number a question asks for', () => {
  test('is the margin when it says margin, else the profit', () => {
    expect(parseQuestion('margin on mahco', TODAY)?.focus).toBe('margin');
    expect(parseQuestion('how much did we make on mahco', TODAY)?.focus).toBe('profit');
  });
});

describe('names that hold a period word, and other ways to ask', () => {
  test.each([
    ['profit for May Foods', 'may foods'],
    ['margin on March Foods last quarter', 'march foods'],
    ['profit for Q3 Logistics', 'q3 logistics'],
    ['how much profit did acme make', 'acme'],
    ["what is acme's profit this month", 'acme'],
    ['profit for Bluebird & Main', 'bluebird & main'],
    ["margin on O'Neil last year", "o'neil"],
    ['profit on J-Mart', 'j-mart'],
  ])('"%s" is about "%s"', (text, entity) => {
    expect(parseQuestion(text, TODAY)?.entityText).toBe(entity);
  });

  test('a name that holds a month keeps the default period', () => {
    expect(parseQuestion('profit for May Foods', TODAY)).toMatchObject({
      periodNamed: false,
      period: { from: '2026-12-01', to: '2026-12-31' },
    });
  });
});

describe('overhead questions', () => {
  test.each([
    'what was our overhead last month',
    'Overhead last month',
    'how much are our fixed costs this year',
    'company costs last quarter',
    'show me running expenses this month',
    'what are our overheads',
  ])('"%s" asks for overhead', (text) => {
    expect(parseQuestion(text, TODAY)).toMatchObject({
      intent: 'overhead',
      focus: 'overhead',
      entityText: '',
    });
  });

  test('reads the period like any other question', () => {
    expect(parseQuestion('what was our overhead last month', TODAY)).toEqual({
      intent: 'overhead',
      focus: 'overhead',
      entityText: '',
      period: { from: '2026-11-01', to: '2026-11-30' },
      periodNamed: true,
    });
    expect(parseQuestion('overhead', TODAY)).toMatchObject({
      periodNamed: false,
      period: { from: '2026-12-01', to: '2026-12-31' },
    });
  });

  test('is never read as a customer named "overhead"', () => {
    expect(parseQuestion('profit after overhead last month', TODAY)?.intent).toBe('overhead');
  });

  test('whole words only', () => {
    expect(parseQuestion('profit for Overheadline Co', TODAY)).toMatchObject({
      intent: 'pulse.profit',
      entityText: 'overheadline co',
    });
    expect(parseQuestion('profit for Fixed Costing Inc', TODAY)).toMatchObject({
      intent: 'pulse.profit',
      entityText: 'fixed costing inc',
    });
  });
});
