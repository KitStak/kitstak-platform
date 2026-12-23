import { describe, expect, it, vi } from 'vitest';
import { MODULES, type Module } from '@kitstak/entitlements';
import {
  appOf,
  getPermission,
  homeApp,
  isRead,
  type Entitlement,
  type Principal,
  type RoleAssignment,
} from '@kitstak/permissions';
import { CAPABILITIES, type Actor, type Capability, type Tenant } from '../src';
import {
  ENTITY_TYPES,
  PANEL_SECTIONS,
  anyPlace,
  isEntityType,
  loadPanel,
  panelActor,
  panelSection,
  panelTenant,
  resolvePanel,
  sectionsFor,
  type PanelSection,
  type PanelSectionId,
  type ResolvePanelInput,
} from '../src/entity-panel';

const ORG = 'org-a';
const SECTIONS = Object.entries(PANEL_SECTIONS) as [PanelSectionId, PanelSection][];

/** One role per app that holds every permission the catalogue names for it, everywhere. */
function everything(): RoleAssignment[] {
  const byApp = new Map<string, Set<string>>();
  for (const [, s] of SECTIONS)
    for (const p of [s.permission, ...(s.actions ?? []).map((a) => a.permission)])
      byApp.set(appOf(p), (byApp.get(appOf(p)) ?? new Set()).add(p));
  return [...byApp].map(([app, permissions]) => ({
    app: app as RoleAssignment['app'],
    role: 'custom:all',
    permissions: [...permissions],
  }));
}
function session(assignments: readonly RoleAssignment[], orgId = ORG): Principal {
  return { kind: 'session', orgId, userId: 'user-1', assignments };
}
function tenant(
  entitlements: Partial<Record<Module, Entitlement>>,
  settings: Tenant['settings'] = {},
): Tenant {
  return { orgId: ORG, entitlements, settings };
}
const ALL_FULL = Object.fromEntries(MODULES.map((m) => [m, 'full'])) as Record<Module, Entitlement>;
function input(over: Partial<ResolvePanelInput> & { assignments?: readonly RoleAssignment[] } = {}) {
  const { assignments, ...rest } = over;
  return {
    tenant: tenant(ALL_FULL),
    user: { principal: session(assignments ?? everything()), apps: MODULES } satisfies Actor,
    host: 'crm',
    entity: 'customer',
    record: { orgId: ORG },
    ...rest,
  } satisfies ResolvePanelInput;
}
const ids = (over?: Parameters<typeof input>[0]) => resolvePanel(input(over)).map((s) => s.id);
const without = (assignments: RoleAssignment[], permission: string) =>
  assignments.map((a) => ({ ...a, permissions: a.permissions.filter((p) => p !== permission) }));

describe('entity panel section catalogue', () => {
  it('covers the six entity types of UX-09', () => {
    expect([...ENTITY_TYPES]).toEqual(['customer', 'product', 'employee', 'facility', 'vendor', 'project']);
    for (const entity of ENTITY_TYPES) expect(sectionsFor(entity).length, entity).toBeGreaterThan(1);
    expect(isEntityType('customer')).toBe(true);
    expect(isEntityType('order')).toBe(false);
  });

  it('binds every section to a read of its own app and every action to that same app', () => {
    for (const [id, s] of SECTIONS) {
      const [app, entity] = id.split('.');
      expect(app, id).toBe(s.app);
      expect(entity, id).toBe(s.entity);
      const read = getPermission(s.permission);
      expect(read, id).toBeDefined();
      expect(homeApp(appOf(s.permission)), id).toBe(s.app);
      expect(isRead(s.permission), id).toBe(true);
      expect(read!.capability, id).toBe(s.app === 'core' ? 'core.org' : s.app + '.app');
      for (const action of s.actions ?? []) {
        expect(getPermission(action.permission), id + ' ' + action.id).toBeDefined();
        expect(homeApp(appOf(action.permission)), id + ' ' + action.id).toBe(s.app);
        expect(isRead(action.permission), id + ' ' + action.id).toBe(false);
      }
    }
  });

  it('names only built read integrations between the host and the section app', () => {
    for (const [id, s] of SECTIONS)
      for (const [host, capability] of Object.entries(s.integrations ?? {})) {
        const def: Capability = CAPABILITIES[capability];
        expect(def.mode, id).toBe('read');
        expect(def.planned, id).toBeUndefined();
        expect(def.closesFallback, id).toBeUndefined();
        expect(def.requires, id).toEqual(expect.arrayContaining([host, s.app]));
        expect(host, id).not.toBe(s.app);
      }
  });

  it('keeps copy free of dashes', () => {
    for (const [id, s] of SECTIONS)
      for (const text of [s.title, ...(s.actions ?? []).map((a) => a.label)])
        expect(text, id).not.toMatch(/[\u2012-\u2015]|--/);
  });
});

describe('resolvePanel: entitlement', () => {
  it('shows every section with its actions when every app is full and the person holds everything', () => {
    for (const entity of ENTITY_TYPES) {
      const resolved = resolvePanel(input({ entity }));
      expect(resolved.map((s) => s.id)).toEqual(sectionsFor(entity));
      for (const s of resolved) {
        expect(s.access, s.id).toBe('full');
        expect(s.actions, s.id).toEqual(panelSection(s.id).actions ?? []);
      }
    }
  });

  it('a locked app contributes nothing, whether it is locked or has no entitlement row', () => {
    for (const entity of ENTITY_TYPES)
      for (const app of MODULES)
        for (const state of ['locked', undefined] as const) {
          const entitlements = { ...ALL_FULL, [app]: state };
          // Portal names no integration, so only the contributing app's own plan decides.
          const got = ids({ entity, host: 'portal', tenant: tenant(entitlements) });
          expect(
            got.some((id) => PANEL_SECTIONS[id].app === app),
            entity + ' ' + app,
          ).toBe(false);
          expect(got).toEqual(sectionsFor(entity).filter((id) => PANEL_SECTIONS[id].app !== app));
        }
  });

  it('a view only app contributes read only sections with no action', () => {
    for (const entity of ENTITY_TYPES)
      for (const app of MODULES) {
        const resolved = resolvePanel(
          input({ entity, host: 'portal', tenant: tenant({ ...ALL_FULL, [app]: 'view_only' }) }),
        );
        expect(resolved.map((s) => s.id)).toEqual(sectionsFor(entity));
        for (const s of resolved) {
          expect(s.access, s.id).toBe(s.app === app ? 'read_only' : 'full');
          if (s.app === app) expect(s.actions, s.id).toEqual([]);
        }
      }
  });

  it('matches the rule over all 729 plan combinations for a customer', () => {
    const states = ['full', 'view_only', 'locked'] as const;
    let checked = 0;
    for (let n = 0; n < 3 ** MODULES.length; n++) {
      const entitlements = Object.fromEntries(
        MODULES.map((m, i) => [m, states[Math.floor(n / 3 ** i) % 3]]),
      ) as Record<Module, Entitlement>;
      // Portal names no integration, so only the contributing app's own plan decides.
      const resolved = resolvePanel(input({ host: 'portal', tenant: tenant(entitlements) }));
      for (const id of sectionsFor('customer')) {
        const app = PANEL_SECTIONS[id].app;
        const state = app === 'core' ? 'full' : entitlements[app];
        const section = resolved.find((s) => s.id === id);
        if (state === 'locked') expect(section, id).toBeUndefined();
        else expect(section?.access, id).toBe(state === 'full' ? 'full' : 'read_only');
        checked++;
      }
    }
    expect(checked).toBe(729 * sectionsFor('customer').length);
  });

  it('shows only Core sections to an organization with no paid app', () => {
    expect(ids({ tenant: tenant({}) })).toEqual(['core.customer.overview']);
  });
});

describe('resolvePanel: permission', () => {
  it('hides a section from a person without its permission and leaves the others', () => {
    for (const [id, s] of SECTIONS) {
      const got = ids({ entity: s.entity, assignments: without(everything(), s.permission) });
      const sharing = sectionsFor(s.entity).filter(
        (other) => PANEL_SECTIONS[other].permission === s.permission,
      );
      expect(got, id).toEqual(sectionsFor(s.entity).filter((other) => !sharing.includes(other)));
    }
  });

  it('drops an action the person may not take and keeps the section', () => {
    for (const [id, s] of SECTIONS)
      for (const action of s.actions ?? []) {
        const section = resolvePanel(
          input({ entity: s.entity, assignments: without(everything(), action.permission) }),
        ).find((r) => r.id === id);
        expect(section?.access, id).toBe('full');
        expect(
          section?.actions.map((a) => a.id),
          id,
        ).not.toContain(action.id);
      }
  });

  it('never counts a role of another app', () => {
    const borrowed = everything().map((a) => (a.app === 'ledger' ? { ...a, app: 'crm' as const } : a));
    expect(ids({ assignments: borrowed })).not.toContain('ledger.customer.financials');
  });

  it('hides an app the person has no seat in', () => {
    const apps = MODULES.filter((m) => m !== 'wms');
    const user = { principal: session(everything()), apps };
    expect(ids({ user })).toEqual(sectionsFor('customer').filter((id) => PANEL_SECTIONS[id].app !== 'wms'));
  });

  it('shows nothing to a person with no role at all', () => {
    for (const entity of ENTITY_TYPES) expect(ids({ entity, assignments: [] })).toEqual([]);
  });

  it('passes the field denies of the section app to the loader', () => {
    const assignments = everything().map((a) =>
      a.app === 'wms' ? { ...a, denies: ['wms.carrier_cost'] } : a,
    );
    const resolved = resolvePanel(input({ assignments }));
    expect(resolved.find((s) => s.id === 'wms.customer.warehouse')?.denies).toEqual(['wms.carrier_cost']);
    expect(resolved.find((s) => s.id === 'crm.customer.relationship')?.denies).toEqual([]);
  });
});

describe('resolvePanel: field denies of a role that does not cover the record', () => {
  it('keeps the deny of a role limited to places when the record names no place', () => {
    const assignments: RoleAssignment[] = [
      ...everything(),
      {
        app: 'wms',
        role: 'custom:limited',
        permissions: [],
        denies: ['wms.carrier_cost'],
        scopes: { warehouse: ['w-1'] },
      },
    ];
    const section = resolvePanel(input({ assignments })).find((s) => s.id === 'wms.customer.warehouse');
    expect(section?.denies).toEqual(['wms.carrier_cost']);
    // The limited role itself still shows nothing.
    expect(ids({ assignments: assignments.filter((a) => a.role === 'custom:limited') })).toEqual([]);
  });
});

describe('resolvePanel: tenancy and principals', () => {
  it('shows nothing for a record of another organization', () => {
    expect(ids({ record: { orgId: 'org-b' } })).toEqual([]);
  });

  it('shows nothing when the session belongs to another organization than the tenant', () => {
    const user = { principal: session(everything(), 'org-b'), apps: MODULES };
    expect(ids({ user })).toEqual([]);
    expect(ids({ user, record: { orgId: 'org-b' } })).toEqual([]);
  });

  it('never opens for a token or a kiosk', () => {
    const assignments = everything();
    const token: Principal = {
      kind: 'token',
      orgId: ORG,
      userId: 'user-1',
      assignments,
      tokenAllows: assignments.flatMap((a) => a.permissions),
    };
    const kiosk: Principal = { kind: 'kiosk', orgId: ORG, siteId: 'site-1', userId: 'user-1', assignments };
    for (const principal of [token, kiosk])
      for (const entity of ENTITY_TYPES)
        expect(ids({ entity, user: { principal, apps: MODULES } })).toEqual([]);
  });
});

describe('resolvePanel: scope', () => {
  const scoped = (site: RoleAssignment['scopes']) =>
    everything().map((a) => (a.app === 'crew' ? { ...a, scopes: site } : a));
  const crew = (over: Parameters<typeof input>[0]) =>
    ids({ entity: 'facility', ...over }).filter((id) => PANEL_SECTIONS[id].app === 'crew');

  it('shows a section to a role limited to the place the record sits in', () => {
    const record = { orgId: ORG, scopes: { crew: { site: 'site-1' } } };
    expect(crew({ assignments: scoped({ site: ['site-1'] }), record })).toEqual(['crew.facility.site']);
    expect(crew({ assignments: scoped({ site: 'all' }), record })).toEqual(['crew.facility.site']);
  });

  it('hides it from a role limited to another place', () => {
    const record = { orgId: ORG, scopes: { crew: { site: 'site-2' } } };
    expect(crew({ assignments: scoped({ site: ['site-1'] }), record })).toEqual([]);
    expect(crew({ assignments: scoped({ site: [] }), record })).toEqual([]);
  });

  it('hides it from a role limited to places when the host does not say where the record sits', () => {
    expect(crew({ assignments: scoped({ site: ['site-1'] }) })).toEqual([]);
    expect(
      crew({
        assignments: scoped({ site: ['site-1'] }),
        record: { orgId: ORG, scopes: { crew: { site: null } } },
      }),
    ).toEqual([]);
    // The place of another app does not stand in for it.
    const record = { orgId: ORG, scopes: { wms: { site: 'site-1' } } };
    expect(crew({ assignments: scoped({ site: ['site-1'] }), record })).toEqual([]);
    expect(crew({ assignments: scoped({ site: 'all' }) })).toEqual(['crew.facility.site']);
  });

  it('decides a per row section row by row', () => {
    const assignments = everything().map((a) =>
      a.app === 'projects' ? { ...a, scopes: { project: ['p-1'] } } : a,
    );
    const section = resolvePanel(input({ assignments })).find((s) => s.id === 'projects.customer.projects');
    expect(section).toBeDefined();
    expect(section!.allowsRow({ project: 'p-1' })).toBe(true);
    expect(section!.allowsRow({ project: 'p-2' })).toBe(false);
    expect(section!.allowsRow({})).toBe(false);

    const none = everything().map((a) => (a.app === 'projects' ? { ...a, scopes: { project: [] } } : a));
    expect(ids({ assignments: none })).not.toContain('projects.customer.projects');

    const whole = resolvePanel(input()).find((s) => s.id === 'crm.customer.relationship');
    expect(whole!.allowsRow({ anything: 'x' })).toBe(true);
  });

  it('still decides the project panel on the project itself', () => {
    const assignments = everything().map((a) =>
      a.app === 'projects' ? { ...a, scopes: { project: ['p-1'] } } : a,
    );
    const on = (project: string) =>
      ids({
        entity: 'project',
        host: 'projects',
        assignments,
        record: { orgId: ORG, scopes: { projects: { project } } },
      });
    expect(on('p-1')).toContain('projects.project.overview');
    expect(on('p-2')).not.toContain('projects.project.overview');
    expect(ids({ entity: 'project', host: 'projects', assignments })).not.toContain(
      'projects.project.overview',
    );
  });
});

describe('resolvePanel: organization switches', () => {
  it('hides a section when the contributing app is switched off', () => {
    const got = ids({ tenant: tenant(ALL_FULL, { 'wms.app': false }) });
    expect(got).toEqual(sectionsFor('customer').filter((id) => PANEL_SECTIONS[id].app !== 'wms'));
  });

  it('hides a section in the host whose integration is switched off, and only there', () => {
    const off = tenant(ALL_FULL, { 'crm.wms.client_link': false });
    expect(ids({ host: 'crm', tenant: off })).not.toContain('wms.customer.warehouse');
    expect(ids({ host: 'projects', tenant: off })).toContain('wms.customer.warehouse');
    expect(ids({ host: 'wms', tenant: off })).toContain('wms.customer.warehouse');
  });

  it('shows an integration read only when the host is view only', () => {
    const resolved = resolvePanel(input({ host: 'crm', tenant: tenant({ ...ALL_FULL, crm: 'view_only' }) }));
    const warehouse = resolved.find((s) => s.id === 'wms.customer.warehouse');
    expect(warehouse?.access).toBe('read_only');
    expect(warehouse?.actions).toEqual([]);
    // Ledger names no integration for CRM, so Ledger's own plan decides.
    expect(resolved.find((s) => s.id === 'ledger.customer.financials')?.access).toBe('full');
  });

  it('hides an integration section when the host is locked', () => {
    const got = ids({ host: 'crm', tenant: tenant({ ...ALL_FULL, crm: 'locked' }) });
    expect(got).toEqual([
      'core.customer.overview',
      'projects.customer.projects',
      'ledger.customer.financials',
    ]);
  });

  it('hides an integration section from a person with no seat in the host', () => {
    const apps = MODULES.filter((m) => m !== 'crm');
    const got = ids({ host: 'crm', user: { principal: session(everything()), apps } });
    expect(got).not.toContain('wms.customer.warehouse');
    expect(got).not.toContain('pulse.customer.profit');
  });
});

describe('loadPanel', () => {
  const content = { facts: [{ label: 'Open orders', value: '3' }] };

  it('runs a loader only for a resolved section and skips a host with no loader', async () => {
    const warehouse = vi.fn(async () => content);
    const financials = vi.fn(async () => content);
    const resolved = resolvePanel(input({ tenant: tenant({ ...ALL_FULL, ledger: 'locked' }) }));
    const loaded = await loadPanel(resolved, {
      'wms.customer.warehouse': warehouse,
      'ledger.customer.financials': financials,
    });
    expect(loaded.map((s) => s.id)).toEqual(['wms.customer.warehouse']);
    expect(loaded[0]).toMatchObject({ app: 'wms', title: 'Warehouse', access: 'full', content });
    expect(warehouse).toHaveBeenCalledOnce();
    expect(financials).not.toHaveBeenCalled();
  });

  it('drops a section with nothing to show and keeps one whose read failed, without its actions', async () => {
    const onError = vi.fn();
    const loaded = await loadPanel(
      resolvePanel(input()),
      {
        'crm.customer.relationship': async () => null,
        'wms.customer.warehouse': async () => {
          throw new Error('down');
        },
        'pulse.customer.profit': async () => content,
      },
      onError,
    );
    expect(loaded.map((s) => [s.id, s.content])).toEqual([
      ['wms.customer.warehouse', null],
      ['pulse.customer.profit', content],
    ]);
    expect(loaded[0]!.actions).toEqual([]);
    expect(onError).toHaveBeenCalledWith('wms.customer.warehouse', expect.any(Error));
  });

  it('ignores a loader keyed by an inherited name', async () => {
    const loaders = Object.create({ 'wms.customer.warehouse': async () => content });
    expect(await loadPanel(resolvePanel(input()), loaders)).toEqual([]);
  });
});

describe('panel viewer inputs', () => {
  const who = { orgId: ORG, userId: 'user-1' };
  const all = {
    crm: 'full',
    wms: 'full',
    projects: 'full',
    pulse: 'full',
    crew: 'full',
    ledger: 'full',
  } as const;

  it('maps plan levels, locks an app left out and keeps only known switches', () => {
    const built = panelTenant(ORG, { crm: 'full', wms: 'read_only' }, [
      ['wms.app', false],
      ['projects.crm.deals', true],
      ['not.a.capability', false],
      ['__proto__', false],
    ]);
    expect(built.entitlements).toEqual({
      crm: 'full',
      wms: 'view_only',
      projects: 'locked',
      pulse: 'locked',
      crew: 'locked',
      ledger: 'locked',
    });
    expect(built.settings).toEqual({ 'wms.app': false, 'projects.crm.deals': true });
  });

  it('gives a seat only where a role grants something', () => {
    const actor = panelActor(who, [
      { app: 'crm', role: 'crm.member', permissions: ['crm.items.read'] },
      { app: 'wms', role: 'custom', permissions: [], denies: ['wms.carrier_cost'] },
      { app: 'core', role: 'core.member', permissions: ['core.org.read'] },
    ]);
    expect(actor.apps).toEqual(['crm']);
    expect(actor.principal).toMatchObject({ kind: 'session', orgId: ORG, userId: 'user-1' });
  });

  it('shows a locked app nothing and a view only app read only, through the built inputs', () => {
    const user = panelActor(who, everything());
    const run = (access: Parameters<typeof panelTenant>[1], switches: [string, boolean][] = []) =>
      resolvePanel({
        tenant: panelTenant(ORG, access, switches),
        user,
        host: 'portal',
        entity: 'customer',
        record: { orgId: ORG },
      });
    expect(run({ ...all, wms: 'locked' }).map((s) => s.id)).not.toContain('wms.customer.warehouse');
    const viewOnly = run({ ...all, wms: 'read_only' }).find((s) => s.id === 'wms.customer.warehouse');
    expect(viewOnly).toMatchObject({ access: 'read_only', actions: [] });
    expect(run(all, [['wms.app', false]]).map((s) => s.id)).not.toContain('wms.customer.warehouse');
    expect(run(all).find((s) => s.id === 'wms.customer.warehouse')?.access).toBe('full');
  });

  it('counts a role limited to some warehouses for a client record, and not one limited to none', () => {
    const role = (warehouse: 'all' | string[]): RoleAssignment => ({
      app: 'wms',
      role: 'custom',
      permissions: ['wms.customers.view'],
      denies: ['wms.carrier_cost'],
      scopes: { warehouse, client: ['c-1'] },
    });
    const seen = (assignments: RoleAssignment[], client: string) =>
      resolvePanel({
        tenant: panelTenant(ORG, all),
        user: panelActor(who, assignments),
        host: 'portal',
        entity: 'customer',
        record: { orgId: ORG, scopes: { wms: { client } } },
      }).map((s) => s.id);
    expect(seen(anyPlace([role(['w-1'])], 'wms', ['warehouse']), 'c-1')).toContain('wms.customer.warehouse');
    expect(seen(anyPlace([role(['w-1'])], 'wms', ['warehouse']), 'c-2')).toEqual([]);
    expect(seen([role(['w-1'])], 'c-1')).toEqual([]);
    const none = anyPlace([role([])], 'wms', ['warehouse']);
    expect(none[0]).toMatchObject({ permissions: [], denies: ['wms.carrier_cost'] });
    expect(seen(none, 'c-1')).toEqual([]);
    const other: RoleAssignment = {
      app: 'crew',
      role: 'x',
      permissions: ['crew.schedule.read'],
      scopes: { site: [] },
    };
    expect(anyPlace([other], 'wms', ['site'])).toEqual([other]);
  });
});
