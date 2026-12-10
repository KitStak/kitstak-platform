import { describe, expect, test } from 'vitest';
import { categoryLabel, overheadLines, overheadSentence } from './overhead';

const PERIOD = { from: '2026-11-01', to: '2026-11-30' };

describe('overheadLines', () => {
  test('puts the biggest category first and keeps the app order for a tie', () => {
    const lines = overheadLines([
      { category: 'rent', cents: 500_000 },
      { category: 'utilities', cents: 0 },
      { category: 'salaried_staff', cents: 2_000_000 },
      { category: 'insurance', cents: 0 },
    ]);
    expect(lines.map((line) => line.category)).toEqual(['salaried_staff', 'rent', 'utilities', 'insurance']);
    expect(lines[0]).toEqual({ category: 'salaried_staff', label: 'Salaried staff', cents: 2_000_000 });
  });

  test('labels a category it does not know from its name', () => {
    expect(categoryLabel('software_seats')).toBe('Software seats');
  });
});

describe('overheadSentence', () => {
  test('says the total and the biggest category', () => {
    const lines = overheadLines([
      { category: 'rent', cents: 500_000 },
      { category: 'salaried_staff', cents: 2_000_000 },
    ]);
    expect(overheadSentence({ source: 'pulse', period: PERIOD, totalCents: 2_500_000, lines })).toBe(
      'Overhead was $25,000 from Nov 1 to Nov 30, 2026, most of it salaried staff ($20,000).',
    );
  });

  test('says nothing is recorded, naming the app, when every category is zero', () => {
    const lines = overheadLines([{ category: 'rent', cents: 0 }]);
    expect(overheadSentence({ source: 'ledger', period: PERIOD, totalCents: 0, lines })).toBe(
      'No overhead is recorded in Ledger from Nov 1 to Nov 30, 2026.',
    );
  });

  test('a single category needs no "most of it"', () => {
    const lines = overheadLines([{ category: 'rent', cents: 300_000 }]);
    expect(overheadSentence({ source: 'pulse', period: PERIOD, totalCents: 300_000, lines })).toBe(
      'Overhead was $3,000 from Nov 1 to Nov 30, 2026.',
    );
  });
});
