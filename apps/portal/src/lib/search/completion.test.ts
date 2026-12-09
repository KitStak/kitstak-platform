import { describe, expect, test } from 'vitest';
import { completionTail, pickCompletion, type CompletionCandidate } from './completion';

const OLD = new Date('2026-11-01T00:00:00Z');
const NEW = new Date('2026-12-01T00:00:00Z');
const candidate = (query: string, uses = 1, lastUsedAt = OLD): CompletionCandidate => ({
  query,
  uses,
  lastUsedAt,
});

describe('pickCompletion', () => {
  test('keeps the typed letters and adds the rest of the past search', () => {
    expect(pickCompletion('ACM', [candidate('acme freight')])).toBe('ACMe freight');
  });

  test('the most used search wins, then the latest', () => {
    expect(pickCompletion('acm', [candidate('acme one', 1, NEW), candidate('acme two', 3)])).toBe('acme two');
    expect(pickCompletion('acm', [candidate('acme one', 2, OLD), candidate('acme two', 2, NEW)])).toBe(
      'acme two',
    );
  });

  test('ignores searches that do not continue the text or are no longer than it', () => {
    expect(
      pickCompletion('acme', [candidate('acme'), candidate('bacme freight'), candidate('ACME')]),
    ).toBeNull();
  });

  test('offers nothing for fewer than three letters', () => {
    expect(pickCompletion('ac', [candidate('acme freight')])).toBeNull();
  });

  test('treats runs of spaces in a past search as one', () => {
    expect(pickCompletion('acme f', [candidate('acme   freight')])).toBe('acme freight');
  });

  test('is null with no candidates', () => {
    expect(pickCompletion('acme', [])).toBeNull();
  });
});

describe('completionTail', () => {
  test('is the rest of the completion while it continues the box', () => {
    expect(completionTail('acme', 'acme freight')).toBe(' freight');
    expect(completionTail('ACME F', 'acme freight')).toBe('reight');
  });

  test('is empty once the box has moved away from it', () => {
    expect(completionTail('acmx', 'acme freight')).toBe('');
    expect(completionTail('acme freight', 'acme freight')).toBe('');
    expect(completionTail('', 'acme freight')).toBe('');
    expect(completionTail('acme', null)).toBe('');
  });
});
