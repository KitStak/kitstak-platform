import { describe, expect, it } from 'vitest';
import { countOf, pluralFor, pluralOf } from './plural';

describe('plural', () => {
  it('knows the board words people use', () => {
    expect(pluralOf('Activity')).toBe('Activities');
    expect(pluralOf('opportunity')).toBe('opportunities');
    expect(pluralOf('Deal')).toBe('Deals');
    expect(pluralOf('Person')).toBe('People');
    expect(pluralOf('box')).toBe('boxes');
    expect(pluralOf('Business')).toBe('Businesses');
    expect(pluralOf('Day')).toBe('Days');
  });

  it('changes only the last word of a phrase', () => {
    expect(pluralOf('Sales activity')).toBe('Sales activities');
  });

  it('leaves a word that is already plural alone', () => {
    expect(pluralOf('Deals')).toBe('Deals');
  });

  it('falls back to items when there is no word', () => {
    expect(pluralOf('  ')).toBe('items');
  });

  it('picks the form for a count', () => {
    expect(pluralFor('activity', 1)).toBe('activity');
    expect(pluralFor('activity', 0)).toBe('activities');
    expect(countOf(1200, 'deal')).toBe('1,200 deals');
    expect(countOf(1, 'deal')).toBe('1 deal');
  });
});
