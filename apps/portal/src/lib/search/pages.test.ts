import { describe, expect, test } from 'vitest';
import { APP_PAGES, pagesFor } from './pages';

const pulse = (path: string): string => `https://pulse.test${path}`;

describe('pagesFor', () => {
  test('leaves out pages whose gate the person does not hold', () => {
    const titles = pagesFor('pulse', new Set(), pulse).map((page) => page.title);
    expect(titles).toContain('Jobs');
    expect(titles).not.toContain('Profit');
    expect(titles).not.toContain('Settings');
  });

  test('shows a gated page when the person holds one of its gates', () => {
    const titles = pagesFor('pulse', new Set(['money']), pulse).map((page) => page.title);
    expect(titles).toContain('Profit');
  });

  test('any one gate of several is enough', () => {
    const titles = pagesFor('ledger', new Set(['bill:approve']), (path) => path).map((page) => page.title);
    expect(titles).toEqual(['Bills', 'Recurring bills']);
  });

  test('builds the address with the given function and marks the row as a page', () => {
    const jobs = pagesFor('pulse', new Set(), pulse).find((page) => page.title === 'Jobs');
    expect(jobs).toMatchObject({
      app: 'pulse',
      kind: 'page',
      href: 'https://pulse.test/jobs',
      subtitle: null,
    });
  });

  test('only returns pages of the app that was asked for', () => {
    expect(
      pagesFor('crew', new Set(['desk', 'admin', 'plan', 'all-crew']), (path) => path).every(
        (page) => page.app === 'crew',
      ),
    ).toBe(true);
  });
});

describe('APP_PAGES', () => {
  test('every page has a path that starts with one slash', () => {
    for (const page of APP_PAGES) expect(page.path).toMatch(/^\/(?!\/)/);
  });

  test('no two pages of one app share a title', () => {
    const keys = APP_PAGES.map((page) => `${page.app}:${page.title}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('every Ledger page is gated: Ledger shows nothing to a person with no rights', () => {
    expect(
      APP_PAGES.filter((page) => page.app === 'ledger').every((page) => (page.gates?.length ?? 0) > 0),
    ).toBe(true);
  });

  test('every WMS page is gated by a permission key', () => {
    expect(
      APP_PAGES.filter((page) => page.app === 'wms').every((page) => (page.gates?.length ?? 0) > 0),
    ).toBe(true);
  });
});
