import { describe, expect, test } from 'vitest';
import { parseSearchReport } from './report';

describe('parseSearchReport', () => {
  test('reads a search that ended without a pick', () => {
    expect(parseSearchReport({ q: '  Mahco  ', count: 0, picked: null })).toEqual({ query: 'Mahco', resultCount: 0, picked: null });
  });

  test('reads a search that ended with a pick', () => {
    const report = parseSearchReport({ q: 'inv 1042', count: 3, picked: { app: 'ledger', kind: 'invoice', position: 1 } });

    expect(report).toEqual({ query: 'inv 1042', resultCount: 3, picked: { app: 'ledger', kind: 'invoice', position: 1 } });
  });

  test('treats a missing pick as no pick', () => {
    expect(parseSearchReport({ q: 'mahco', count: 2 })?.picked).toBeNull();
  });

  test.each([
    ['not an object', 'mahco'],
    ['nothing', null],
    ['a query that is too short', { q: 'm', count: 1, picked: null }],
    ['a query that is not text', { q: 42, count: 1, picked: null }],
    ['a count that is not a whole number', { q: 'mahco', count: 1.5, picked: null }],
    ['a count below zero', { q: 'mahco', count: -1, picked: null }],
    ['a count that is text', { q: 'mahco', count: '3', picked: null }],
    ['an app that does not exist', { q: 'mahco', count: 1, picked: { app: 'payroll', kind: 'job', position: 0 } }],
    ['a kind that does not exist', { q: 'mahco', count: 1, picked: { app: 'pulse', kind: '<script>', position: 0 } }],
    ['a position off the list', { q: 'mahco', count: 1, picked: { app: 'pulse', kind: 'job', position: 500 } }],
    ['a pick that is not an object', { q: 'mahco', count: 1, picked: 'pulse' }],
  ])('refuses %s', (_name, body) => {
    expect(parseSearchReport(body)).toBeNull();
  });
});
