import { describe, expect, test } from 'vitest';
import { parseSearchReport } from './report';

describe('parseSearchReport', () => {
  test('reads a search that ended without a pick', () => {
    expect(parseSearchReport({ q: '  Mahco  ', count: 0, picked: null })).toEqual({
      query: 'Mahco',
      resultCount: 0,
      picked: null,
    });
  });

  test('reads a search that ended with a pick', () => {
    const report = parseSearchReport({
      q: 'inv 1042',
      count: 3,
      picked: { app: 'ledger', kind: 'invoice', position: 1 },
    });

    expect(report).toEqual({
      query: 'inv 1042',
      resultCount: 3,
      picked: { app: 'ledger', kind: 'invoice', position: 1, link: null },
    });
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
    [
      'an app that does not exist',
      { q: 'mahco', count: 1, picked: { app: 'payroll', kind: 'job', position: 0 } },
    ],
    [
      'a kind that does not exist',
      { q: 'mahco', count: 1, picked: { app: 'pulse', kind: '<script>', position: 0 } },
    ],
    [
      'a position off the list',
      { q: 'mahco', count: 1, picked: { app: 'pulse', kind: 'job', position: 500 } },
    ],
    ['a pick that is not an object', { q: 'mahco', count: 1, picked: 'pulse' }],
  ])('refuses %s', (_name, body) => {
    expect(parseSearchReport(body)).toBeNull();
  });
});

describe('parseSearchReport link', () => {
  const picked = (extra: Record<string, unknown>) => ({
    q: 'mahco',
    count: 2,
    picked: { app: 'pulse', kind: 'customer', position: 0, ...extra },
  });

  test('keeps the link of a record that was opened', () => {
    const link = parseSearchReport(
      picked({ href: 'https://pulse.test/clients/1', title: ' Mahco  Inc ', subtitle: 'Customer' }),
    )?.picked?.link;
    expect(link).toEqual({ href: 'https://pulse.test/clients/1', title: 'Mahco Inc', subtitle: 'Customer' });
  });

  test('keeps a Portal page path', () => {
    expect(parseSearchReport(picked({ href: '/billing', title: 'Billing' }))?.picked?.link?.href).toBe(
      '/billing',
    );
  });

  test.each([
    ['a script address', 'javascript:alert(1)'],
    ['a data address', 'data:text/html,hi'],
    ['a protocol relative address', '//evil.test/x'],
    ['an address with a space', 'https://pulse.test/a b'],
    ['an address that is too long', `https://pulse.test/${'a'.repeat(500)}`],
  ])('drops %s', (_name, href) => {
    expect(parseSearchReport(picked({ href, title: 'Mahco' }))?.picked?.link).toBeNull();
  });

  test('drops a link without a title, and never remembers an app or a question', () => {
    expect(parseSearchReport(picked({ href: '/billing' }))?.picked?.link).toBeNull();
    expect(
      parseSearchReport({
        q: 'mahco',
        count: 1,
        picked: { app: 'crm', kind: 'app', position: 0, href: 'https://crm.test', title: 'CRM' },
      })?.picked?.link,
    ).toBeNull();
  });
});

describe('parseSearchReport from the Recent list', () => {
  test('needs no query and takes the link of the row', () => {
    const body = {
      recent: true,
      picked: { app: 'pulse', kind: 'job', position: 0, href: 'https://pulse.test/jobs/1', title: 'Job 1' },
    };
    expect(parseSearchReport(body)).toEqual({
      query: null,
      resultCount: 0,
      picked: {
        app: 'pulse',
        kind: 'job',
        position: 0,
        link: { href: 'https://pulse.test/jobs/1', title: 'Job 1', subtitle: null },
      },
    });
  });

  test('is refused without a usable link', () => {
    expect(
      parseSearchReport({ recent: true, picked: { app: 'pulse', kind: 'job', position: 0 } }),
    ).toBeNull();
    expect(parseSearchReport({ recent: true, picked: null })).toBeNull();
  });
});
