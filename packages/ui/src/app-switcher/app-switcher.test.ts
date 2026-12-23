import { describe, expect, it } from 'vitest';
import { canOpenApp, cleanQuery, matchApps, readSearchAnswer, resultHref, switcherApps } from './model';

const urls = {
  portal: 'https://portal.test/',
  crm: 'https://crm.test',
  wms: 'https://wms.test',
  projects: 'https://projects.test',
  pulse: 'https://pulse.test',
  crew: 'https://crew.test',
  ledger: 'https://ledger.test',
};

const ids = (access: Parameters<typeof switcherApps>[0]) => switcherApps(access).map((app) => app.id);

describe('switcherApps', () => {
  it('lists the Portal first, then every app, when no plan state is passed', () => {
    expect(ids({ current: 'crm', urls })).toEqual([
      'portal',
      'crm',
      'wms',
      'projects',
      'pulse',
      'crew',
      'ledger',
    ]);
  });

  it('hides an app that is not in the plan instead of showing it locked', () => {
    expect(ids({ current: 'crm', urls, planBadges: { wms: 'not_in_plan', ledger: 'not_in_plan' } })).toEqual([
      'portal',
      'crm',
      'projects',
      'pulse',
      'crew',
    ]);
  });

  it('hides apps by the old entitled flags and the notInPlan list', () => {
    expect(ids({ current: 'crm', urls, entitled: { crm: true, wms: false, crew: false } })).not.toContain(
      'wms',
    );
    expect(ids({ current: 'crm', urls, entitled: { crm: true, wms: false, crew: false } })).not.toContain(
      'crew',
    );
    expect(ids({ current: 'crm', urls, notInPlan: ['projects'] })).not.toContain('projects');
  });

  it('lets the plan badge win over the old entitled flag', () => {
    expect(
      canOpenApp('wms', {
        current: 'crm',
        urls,
        entitled: { crm: true, wms: false },
        planBadges: { wms: 'trial' },
      }),
    ).toBe(true);
  });

  it('keeps view only and payment due apps, because they still open', () => {
    expect(ids({ current: 'crm', urls, planBadges: { wms: 'view_only', pulse: 'past_due' } })).toEqual(
      expect.arrayContaining(['wms', 'pulse']),
    );
  });

  it('always lists the app the person is in, even when its plan says otherwise', () => {
    const apps = switcherApps({ current: 'crm', urls, planBadges: { crm: 'not_in_plan' } });
    expect(apps.find((app) => app.id === 'crm')).toMatchObject({ current: true, href: 'https://crm.test' });
  });

  it('lists the current app even when its origin is not passed', () => {
    const { crew: _crew, ...noCrew } = urls;
    expect(ids({ current: 'crew', urls: noCrew })).toContain('crew');
    expect(ids({ current: 'pulse', urls: noCrew })).not.toContain('crew');
  });

  it('shows a billing only person the Portal alone, opening Billing', () => {
    const apps = switcherApps({ current: 'projects', urls, billingOnly: true });
    expect(apps.map((app) => app.id)).toEqual(['portal', 'projects']);
    expect(apps[0]).toMatchObject({ href: 'https://portal.test/billing', label: 'Home' });
  });

  it('shows a warehouse only person the Portal, the WMS and Crew, and only what the plan holds', () => {
    expect(ids({ current: 'wms', urls, warehouseOnly: true })).toEqual(['portal', 'wms', 'crew']);
    expect(
      ids({ current: 'crew', urls, warehouseOnly: true, planBadges: { wms: 'not_in_plan', crm: 'active' } }),
    ).toEqual(['portal', 'crew']);
    // On a lock screen of another app the app itself is still listed as the current one.
    expect(ids({ current: 'crm', urls, warehouseOnly: true })).toEqual(['portal', 'crm', 'wms', 'crew']);
    expect(switcherApps({ current: 'wms', urls, warehouseOnly: true })[0]).toMatchObject({
      href: 'https://portal.test/',
      label: 'Home',
    });
    for (const id of ['crm', 'projects', 'pulse', 'ledger'] as const)
      expect(canOpenApp(id, { current: 'wms', urls, warehouseOnly: true })).toBe(false);
  });
});

describe('matchApps', () => {
  const apps = switcherApps({ current: 'crm', urls });

  it('finds an app by its short name, full name or what it does', () => {
    expect(matchApps(apps, 'led').map((app) => app.id)).toEqual(['ledger']);
    expect(matchApps(apps, 'KitStak wms').map((app) => app.id)).toEqual(['wms']);
    expect(matchApps(apps, 'time clock').map((app) => app.id)).toEqual(['crew']);
  });

  it('matches nothing for empty text', () => {
    expect(matchApps(apps, '   ')).toEqual([]);
  });
});

describe('cleanQuery', () => {
  it('joins inner spaces and trims', () => {
    expect(cleanQuery('  acme   corp ')).toBe('acme corp');
  });
});

describe('readSearchAnswer', () => {
  it('keeps record rows and drops app rows, question rows and unknown apps', () => {
    const answer = readSearchAnswer({
      ok: true,
      results: [
        {
          id: 'c1',
          app: 'crm',
          kind: 'customer',
          title: 'Acme',
          subtitle: null,
          href: 'https://crm.test/acme/c1',
        },
        {
          id: 'crm',
          app: 'crm',
          kind: 'app',
          title: 'KitStak CRM',
          subtitle: null,
          href: 'https://crm.test',
        },
        { id: 'x', app: 'other', kind: 'customer', title: 'Nope', subtitle: null, href: '/' },
        { id: 'p', app: 'portal', kind: 'page', title: 'Billing', href: '/billing' },
      ],
    });
    expect(answer?.results.map((row) => row.id)).toEqual(['c1', 'p']);
    expect(answer?.results[1]?.subtitle).toBeNull();
  });

  it('reads an error answer and refuses a body of the wrong shape', () => {
    expect(readSearchAnswer({ ok: false, results: [], error: 'Sign in to search.' })).toMatchObject({
      ok: false,
      error: 'Sign in to search.',
    });
    expect(
      readSearchAnswer({
        ok: false,
        results: [],
        error: { code: 'UNAUTHENTICATED', message: 'Sign in to search.' },
      }),
    ).toMatchObject({ ok: false, error: 'Sign in to search.' });
    expect(readSearchAnswer({ ok: false, results: [], error: { code: 'X' } })?.error).toBeNull();
    expect(readSearchAnswer({ results: 'no' })).toBeNull();
    expect(readSearchAnswer(null)).toBeNull();
  });
});

describe('resultHref', () => {
  it('keeps an absolute record link and reads a Portal path against the Portal', () => {
    expect(resultHref('https://crm.test/acme/c1', urls.portal)).toBe('https://crm.test/acme/c1');
    expect(resultHref('/billing', urls.portal)).toBe('https://portal.test/billing');
  });

  it('sends anything that is not http(s) home', () => {
    expect(resultHref('javascript:alert(1)', urls.portal)).toBe('https://portal.test/');
  });
});
