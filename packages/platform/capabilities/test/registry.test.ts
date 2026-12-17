import { describe, expect, it } from 'vitest';
import { MODULES } from '@kitstak/entitlements';
import { getPermission, permissionsOf, APPS } from '@kitstak/permissions';
import {
  availability,
  providerFor,
  type SingleProvider,
  can,
  canAccess,
  domainAccess,
  CAPABILITIES,
  MANIFESTS,
  providers,
  type Actor,
  type Tenant,
  type CapabilityId,
  type Capability,
} from '../src';
const tenant: Tenant = { orgId: 'a', entitlements: { ledger: 'full' }, settings: {} };
const action = { permission: 'ledger.payables.read', capability: 'ledger.reports.vendor1099' } as const;
const actor: Actor = {
  apps: ['ledger'],
  principal: {
    orgId: 'a',
    kind: 'session',
    userId: 'u',
    assignments: [
      {
        app: 'ledger',
        role: 'custom:test',
        permissions: [action.permission, 'ledger.invoices.write'],
        scopes: { site: ['one'] },
      },
    ],
  },
};
describe('T-09 inventory', () => {
  it('keeps permissions and manifests consistent without hard dependencies on sibling apps', () => {
    for (const app of APPS)
      for (const p of permissionsOf(app)) expect(Object.hasOwn(CAPABILITIES, p.capability), p.id).toBe(true);
    for (const [app, m] of Object.entries(MANIFESTS)) {
      expect(m.requires.every((id) => id.startsWith('core.'))).toBe(true);
      expect(new Set(m.provides)).toEqual(
        new Set(Object.keys(CAPABILITIES).filter((id) => id.startsWith(app + '.'))),
      );
    }
    for (const [id, d] of Object.entries<Capability>(CAPABILITIES)) {
      expect(getPermission(id)).toBeUndefined();
      if (d.permission) expect(getPermission(d.permission)).toBeDefined();
      if (d.mode === 'write') expect(d.requires).toContain(d.writes);
      if (!/^(core|portal)\./.test(id)) expect(d.requires).toContain(id.split('.')[0]);
    }
  });
  it('evaluates every capability under all 64 module combinations', () => {
    for (let mask = 0; mask < 64; mask++) {
      const on = MODULES.filter((_, i) => mask & (1 << i));
      const org = { ...tenant, entitlements: Object.fromEntries(on.map((m) => [m, 'full'])) };
      for (const [id, d] of Object.entries<Capability>(CAPABILITIES)) {
        const enabled =
          !d.planned &&
          !d.optIn &&
          d.requires.every((g) => (typeof g === 'string' ? on.includes(g) : g.some((m) => on.includes(m))));
        expect(availability(org, MODULES, id as CapabilityId), id).toBe(enabled ? 'full' : 'off');
      }
    }
  });
  it('handles any-of, read only, fallback and opt-in rules', () => {
    const org: Tenant = {
      ...tenant,
      entitlements: { pulse: 'full', ledger: 'view_only', crew: 'view_only', crm: 'full' },
    };
    expect(providers(org, ['ledger'], 'portal.ask')).toEqual(['ledger']);
    expect(providers({ ...org, settings: { 'portal.ask': false } }, MODULES, 'portal.ask')).toEqual([]);
    expect(availability(org, MODULES, 'crm.ledger.balances')).toBe('read_only');
    expect(availability(org, MODULES, 'pulse.labor.from_crew')).toBe('off');
    expect(availability(org, MODULES, 'pulse.labor.from_crew.by_job')).toBe('off');
    expect(
      availability(
        { ...org, settings: { 'pulse.labor.from_crew.by_job': true } },
        MODULES,
        'pulse.labor.from_crew.by_job',
      ),
    ).toBe('read_only');
  });
});
it('checks tenant and all six layers in order, retaining scope and state', () => {
  expect(canAccess(tenant, actor, action)).toMatchObject({ allow: true });
  expect(canAccess(tenant, actor, action, { orgId: 'other' })).toMatchObject({ status: 404 });
  expect(canAccess({ ...tenant, entitlements: {} }, actor, action)).toMatchObject({ layer: 'entitlement' });
  expect(canAccess({ ...tenant, settings: { [action.capability]: false } }, actor, action)).toMatchObject({
    layer: 'configuration',
  });
  expect(canAccess(tenant, { ...actor, apps: [] }, action)).toMatchObject({ layer: 'app' });
  expect(
    canAccess(tenant, { ...actor, principal: { ...actor.principal, assignments: [] } }, action),
  ).toMatchObject({ layer: 'permission' });
  expect(
    canAccess(
      tenant,
      actor,
      {
        ...action,
        state: () => {
          throw Error();
        },
      },
      { orgId: 'a', scope: { site: 'two' } },
    ),
  ).toMatchObject({ layer: 'scope' });
  expect(canAccess(tenant, actor, { ...action, state: () => 'closed' })).toMatchObject({ status: 409 });
  expect(canAccess(tenant, actor, { ...action, permission: 'ledger.invoices.write' })).toMatchObject({
    layer: 'unknown',
  });
  expect(
    canAccess({ ...tenant, entitlements: { ledger: 'view_only' } }, actor, {
      permission: 'ledger.invoices.write',
    }),
  ).toMatchObject({ status: 402 });
});

it('never turns an exposure check into a record authorization or a grant for another tenant', () => {
  const ctx = { tenant, user: actor };
  expect(can(ctx, { capability: 'ledger.app' })).toBe(true);
  expect(can(ctx, { permission: 'ledger.payables.read' })).toBe(true);
  expect(can({ ...ctx, resource: { orgId: tenant.orgId } }, { capability: 'ledger.app' })).toBe(false);
  expect(can({ ...ctx, tenant: { ...tenant, orgId: 'b' } }, { capability: 'ledger.app' })).toBe(false);
  expect(
    can(
      { ...ctx, user: { ...actor, principal: { ...actor.principal, assignments: [] } } },
      { capability: action.capability },
    ),
  ).toBe(false);
});
it('keeps token restrictions and checks the written app on a cross-app action', () => {
  const principal = { ...actor.principal, kind: 'token', userId: 'u', tokenAllows: [] } as const;
  expect(canAccess(tenant, { ...actor, principal }, action)).toMatchObject({ layer: 'token' });
  const org: Tenant = { ...tenant, entitlements: { crm: 'full', projects: 'view_only' } };
  expect(availability(org, MODULES, 'crm.projects.tasks')).toBe('off');
  expect(availability(org, MODULES, 'crm.projects.programs')).toBe('read_only');
});

it('resolves each live single-provider bridge and keeps its host separate', () => {
  const entries = Object.entries<Capability>(CAPABILITIES).filter(
    ([, d]) => !d.planned && !d.inReview && d.requires.length === 2,
  );
  expect(entries.length).toBe(41);
  for (const [id, d] of entries) {
    const [host, provider] = d.requires;
    expect(host).toBe(id.split('.')[0]);
    expect(providerFor(id as SingleProvider)).toBe(provider);
    expect(provider).not.toBe(host);
  }
});

it('requires matching tenant, app, and grants after the request gate for all six domains', () => {
  for (const app of MODULES) {
    const id = permissionsOf(app).find((p) => p.capability === app + '.app')!.id;
    const principal = {
      kind: 'session',
      orgId: 'a',
      userId: 'u',
      assignments: [{ app, role: 'custom:test', permissions: [id] }],
    } as const;
    expect(domainAccess(app, principal, id, { orgId: 'a' }).allow, app).toBe(true);
    expect(domainAccess(app, principal, id, { orgId: 'b' })).toMatchObject({ status: 404 });
    expect(domainAccess(app, { ...principal, assignments: [] }, id, { orgId: 'a' }).allow).toBe(false);
    expect(domainAccess(app === 'crm' ? 'wms' : 'crm', principal, id, { orgId: 'a' }).allow).toBe(false);
  }
});

it('applies parent switches to feature reads and any-of providers without granting a seat', () => {
  const settings = { 'ledger.app': false } as const;
  const org: Tenant = { ...tenant, entitlements: { ledger: 'full', pulse: 'full', crm: 'full' }, settings };
  expect(providers(org, MODULES, 'portal.ask')).toEqual(['pulse']);
  expect(providers(org, ['ledger'], 'portal.ask')).toEqual([]);
  expect(availability(org, MODULES, 'crm.ledger.balances')).toBe('off');
  expect(canAccess(org, actor, action)).toMatchObject({ allow: false, layer: 'configuration' });
});

it('checks each capability across all 729 absent, view-only and full state vectors', () => {
  const levels = ['locked', 'view_only', 'full'] as const;
  expect(MODULES).toHaveLength(6);
  for (let i = 0; i < 3 ** MODULES.length; i++) {
    const entitlements = Object.fromEntries(
      MODULES.map((m, k) => [m, levels[Math.floor(i / 3 ** k) % 3]]),
    ) as Tenant['entitlements'];
    const org = { ...tenant, entitlements };
    for (const [id, d] of Object.entries<Capability>(CAPABILITIES)) {
      let expected = 'full';
      for (const requirement of d.requires) {
        const options = typeof requirement === 'string' ? [requirement] : requirement;
        if (options.some((m) => entitlements[m] === 'full')) continue;
        if (!d.closesFallback && options.some((m) => entitlements[m] === 'view_only' && m !== d.writes))
          expected = 'read_only';
        else {
          expected = 'off';
          break;
        }
      }
      if (d.planned || d.optIn) expected = 'off';
      const actual = availability(org, MODULES, id as CapabilityId);
      if (actual !== expected) throw Error(`vector ${i}, ${id}: expected ${expected}, received ${actual}`);
    }
  }
});

it('removes each disabled app across all 729 entitlement vectors', () => {
  const levels = ['locked', 'view_only', 'full'] as const;
  const ids = Object.keys(CAPABILITIES) as CapabilityId[];
  for (const app of MODULES) {
    const remaining = MODULES.filter((m) => m !== app);
    const capability = `${app}.app` as const;
    const permission = permissionsOf(app).find((p) => p.capability === capability)!.id;
    for (let i = 0; i < 729; i++) {
      const entitlements = Object.fromEntries(
        MODULES.map((m, k) => [m, levels[Math.floor(i / 3 ** k) % 3]]),
      ) as Tenant['entitlements'];
      const baseline = { ...tenant, entitlements };
      const disabled = { ...baseline, settings: { [capability]: false } };
      for (const id of ids) {
        // Removing the seat gives a reference result independent of the switch.
        if (
          availability(disabled, MODULES, id) !== availability(baseline, remaining, id) ||
          providers(disabled, MODULES, id).join(',') !== providers(baseline, remaining, id).join(',')
        )
          throw Error(`vector ${i}: disabling ${app} did not remove it from ${id}`);
      }
      if (entitlements[app] === 'full') {
        // The child remains configured. Only the parent switch can deny this valid report read.
        if (app === 'ledger') {
          const report = canAccess(disabled, actor, action);
          if (
            !canAccess(baseline, actor, action).allow ||
            report.allow ||
            report.code !== 'capability.disabled'
          )
            throw Error(`vector ${i}: the parent switch must block the enabled 1099 report`);
        }
        const result = canAccess(disabled, { ...actor, apps: MODULES }, { capability, permission });
        if (result.allow || result.code !== 'capability.disabled')
          throw Error(`vector ${i}: ${app} must fail at configuration`);
      }
    }
  }
}, 20000);

it('never lets a tenant-supplied checkedApp field bypass the plan or the organization switch', () => {
  const permission = action.permission;
  const locked = { ...tenant, entitlements: {}, checkedApp: 'ledger' } as const;
  const disabled = { ...tenant, settings: { 'ledger.app': false }, checkedApp: 'ledger' } as const;
  expect(canAccess(locked, actor, { permission })).toMatchObject({ layer: 'entitlement' });
  expect(canAccess(disabled, actor, { permission })).toMatchObject({ layer: 'configuration' });
});

it('requires real provider checks for cross-app grants even after a host gate', () => {
  const permission = 'ledger.balances.read';
  const principal = {
    ...actor.principal,
    assignments: [{ app: 'ledger', role: 'custom:balances', permissions: [permission] }],
  } as const;
  expect(domainAccess('ledger', principal, permission, { orgId: tenant.orgId })).toMatchObject({
    allow: false,
  });
  const org = { ...tenant, entitlements: { ledger: 'full', crm: 'full' } } as const;
  expect(canAccess(org, { principal, apps: ['crm', 'ledger'] }, { permission }).allow).toBe(true);
  expect(canAccess(org, { principal, apps: ['ledger'] }, { permission })).toMatchObject({ layer: 'app' });
});

it.each(MODULES)('%s enforces all six layers before allowing a record', (app) => {
  const capability = `${app}.app` as const;
  const permission = permissionsOf(app).find((p) => p.capability === capability)!.id;
  const enabled = { orgId: 'org', entitlements: { [app]: 'full' as const }, settings: {} };
  const user: Actor = {
    apps: [app],
    principal: {
      kind: 'session',
      userId: 'user',
      orgId: enabled.orgId,
      assignments: [{ app, role: 'custom:reader', permissions: [permission], scopes: { site: ['north'] } }],
    },
  };
  const record = { orgId: 'org', scope: { site: 'north' } };
  const action = { permission, capability };
  expect(canAccess(enabled, user, action, record)).toMatchObject({ allow: true });
  expect(canAccess({ ...enabled, entitlements: {} }, user, action, record)).toMatchObject({
    layer: 'entitlement',
  });
  expect(canAccess({ ...enabled, settings: { [capability]: false } }, user, action, record)).toMatchObject({
    layer: 'configuration',
  });
  expect(canAccess(enabled, { ...user, apps: [] }, action, record)).toMatchObject({ layer: 'app' });
  expect(
    canAccess(enabled, { ...user, principal: { ...user.principal, assignments: [] } }, action, record),
  ).toMatchObject({ layer: 'permission' });
  expect(canAccess(enabled, user, action, { ...record, scope: { site: 'south' } })).toMatchObject({
    layer: 'scope',
  });
  expect(canAccess(enabled, user, { ...action, state: () => 'closed' }, record)).toMatchObject({
    layer: 'state',
  });
});
