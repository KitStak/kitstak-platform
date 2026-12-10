import { describe, expect, test, vi } from 'vitest';
import type { Module } from '@kitstak/entitlements';
import type { SearchResult } from '@/lib/search/types';
import type { SearchContext, SearchSource } from './context';

// The real sources read the database; this file tests only how their rows are put together.
vi.mock('./sources/crm', () => ({ searchCrm: vi.fn() }));
vi.mock('./sources/wms', () => ({ searchWms: vi.fn() }));
vi.mock('./sources/projects', () => ({ searchProjects: vi.fn() }));
vi.mock('./sources/pulse', () => ({ searchPulse: vi.fn() }));
vi.mock('./sources/crew', () => ({ searchCrew: vi.fn() }));
vi.mock('./sources/ledger', () => ({ searchLedger: vi.fn() }));

const { runSearch, SEARCH_RESULT_LIMIT } = await import('./run');

const ctx = { query: 'mahco' } as SearchContext;

function row(app: Module, title: string): SearchResult {
  return {
    id: `${app}-${title}`,
    app,
    kind: 'customer',
    title,
    subtitle: null,
    href: `https://${app}.test/${title}`,
  };
}

function sourcesOf(overrides: Partial<Record<Module, SearchSource>>): Record<Module, SearchSource> {
  const never: SearchSource = async () => {
    throw new Error('this app must not be searched');
  };
  return { crm: never, wms: never, projects: never, pulse: never, crew: never, ledger: never, ...overrides };
}

describe('runSearch', () => {
  test('searches only the apps the plan opens', async () => {
    const pulse = vi.fn<SearchSource>(async () => [row('pulse', 'Mahco')]);
    const out = await runSearch({
      ctx,
      entitled: ['pulse'],
      portalGates: new Set(),
      sources: sourcesOf({ pulse }),
    });

    expect(pulse).toHaveBeenCalledOnce();
    expect(out.failed).toEqual([]);
    expect(out.results.map((r) => r.title)).toEqual(['Mahco']);
  });

  test('keeps the other apps when one fails, and reports the one that failed', async () => {
    const onSourceError = vi.fn();
    const boom = new Error('pool wedged');
    const out = await runSearch({
      ctx,
      entitled: ['pulse', 'ledger'],
      portalGates: new Set(),
      sources: sourcesOf({
        pulse: async () => {
          throw boom;
        },
        ledger: async () => [row('ledger', 'Mahco Foods')],
      }),
      onSourceError,
    });

    expect(out.results.map((r) => r.app)).toEqual(['ledger']);
    expect(out.failed).toEqual(['pulse']);
    expect(onSourceError).toHaveBeenCalledWith('pulse', boom);
  });

  test('never returns more rows than the box shows', async () => {
    const many = Array.from({ length: 30 }, (_, i) => row('crm', `Mahco ${i}`));
    const more = Array.from({ length: 30 }, (_, i) => row('pulse', `Mahco job ${i}`));
    const out = await runSearch({
      ctx,
      entitled: ['crm', 'pulse'],
      portalGates: new Set(),
      sources: sourcesOf({ crm: async () => many, pulse: async () => more }),
    });

    expect(out.results).toHaveLength(SEARCH_RESULT_LIMIT);
  });

  test('offers Portal billing only to a person who passes the billing gate', async () => {
    const billing = { ...ctx, query: 'billing' };
    const member = await runSearch({
      ctx: billing,
      entitled: [],
      portalGates: new Set(),
      sources: sourcesOf({}),
    });
    const owner = await runSearch({
      ctx: billing,
      entitled: [],
      portalGates: new Set(['billing']),
      sources: sourcesOf({}),
    });

    expect(member.results.some((r) => r.href === '/billing')).toBe(false);
    expect(owner.results.some((r) => r.href === '/billing')).toBe(true);
  });

  test('searches an app once even when the plan lists it twice', async () => {
    const crm = vi.fn<SearchSource>(async () => []);
    await runSearch({ ctx, entitled: ['crm', 'crm'], portalGates: new Set(), sources: sourcesOf({ crm }) });

    expect(crm).toHaveBeenCalledOnce();
  });

  test('gives up on an app that does not answer in time, and keeps the rest', async () => {
    const out = await runSearch({
      ctx,
      entitled: ['wms', 'ledger'],
      portalGates: new Set(),
      timeoutMs: 20,
      sources: sourcesOf({
        wms: () => new Promise(() => undefined),
        ledger: async () => [row('ledger', 'Mahco Foods')],
      }),
    });

    expect(out.failed).toEqual(['wms']);
    expect(out.results.map((r) => r.app)).toEqual(['ledger']);
  });

  test('runs every app through the wrapper it is given', async () => {
    const pulse = vi.fn<SearchSource>(async (c) => [row('pulse', c.query)]);
    const wrap = vi.fn(
      (source: SearchSource): SearchSource =>
        (c) =>
          source({ ...c, query: `wrapped ${c.query}` }),
    );

    const out = await runSearch({
      ctx,
      entitled: ['pulse'],
      portalGates: new Set(),
      sources: sourcesOf({ pulse }),
      wrap,
    });

    expect(wrap).toHaveBeenCalledOnce();
    expect(out.results.map((x) => x.title)).toEqual(['wrapped mahco']);
  });

  test('reports an app whose wrapper fails', async () => {
    const out = await runSearch({
      ctx,
      entitled: ['pulse'],
      portalGates: new Set(),
      sources: sourcesOf({ pulse: async () => [row('pulse', 'Mahco')] }),
      wrap: () => async () => {
        throw new Error('canceling statement due to statement timeout');
      },
      onSourceError: () => undefined,
    });

    expect(out.results).toEqual([]);
    expect(out.failed).toEqual(['pulse']);
  });

  test('puts a record the person opens often ahead of an equal match', async () => {
    const out = await runSearch({
      ctx,
      entitled: ['pulse'],
      portalGates: new Set(),
      sources: sourcesOf({ pulse: async () => [row('pulse', 'Mahco East'), row('pulse', 'Mahco West')] }),
      picks: [
        {
          href: row('pulse', 'Mahco West').href,
          kind: row('pulse', 'Mahco West').kind,
          pickCount: 4,
          lastPickedAt: new Date(),
        },
      ],
    });

    expect(out.results.map((r) => r.title)).toEqual(['Mahco West', 'Mahco East']);
  });
});
