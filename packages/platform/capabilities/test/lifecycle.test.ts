/**
 * CAP-05: every application manifest states its entitlement, permissions, data dependencies,
 * standalone and integrated behavior, navigation, activation, deactivation and history rule, and
 * the access engine behaves the way the manifest says. The entitlement rows go through the real
 * rule (`moduleAccess`), so a change to the rule that breaks a manifest fails here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MODULES,
  moduleAccess,
  GRACE_DAYS,
  type Module,
  type ModuleEntitlement,
} from '@kitstak/entitlements';
import { isRead, permissionsOf, type Entitlement } from '@kitstak/permissions';
import {
  availability,
  canAccess,
  CAPABILITIES,
  MANIFESTS,
  type Actor,
  type Capability,
  type CapabilityId,
  type Tenant,
} from '../src';

const ROOT = new URL('../../../../', import.meta.url);
const NOW = new Date('2026-06-15T12:00:00Z');
const DAY = 86_400_000;
const days = (n: number) => new Date(NOW.getTime() + n * DAY);
const row = (
  status: ModuleEntitlement['status'],
  periodEnd: Date | null,
  source: ModuleEntitlement['source'] = 'stripe',
) => ({ status, periodEnd, source }) as ModuleEntitlement;

/** The plan state the access engine is given for what the entitlement rule answers. */
const STATE = { full: 'full', read_only: 'view_only', locked: 'locked' } as const satisfies Record<
  ReturnType<typeof moduleAccess>,
  Entitlement
>;
const tenantWith = (app: Module, state: Entitlement, others: Entitlement = 'full'): Tenant => ({
  orgId: 'org',
  entitlements: Object.fromEntries(MODULES.map((m) => [m, m === app ? state : others])),
  settings: {},
});
/** Someone with every permission of the app, and a seat in every app. */
const everyRight = (app: Module): Actor => ({
  apps: MODULES,
  principal: {
    orgId: 'org',
    kind: 'session',
    userId: 'user',
    assignments: [{ app, role: 'custom:all', permissions: permissionsOf(app).map((p) => p.id), scopes: {} }],
  },
});
const apps = Object.keys(MANIFESTS) as (keyof typeof MANIFESTS)[];
const licensed = MODULES;

describe('CAP-05 manifests', () => {
  it('has one manifest per application, and the licensed ones are exactly the plan modules', () => {
    expect([...apps].sort()).toEqual([...MODULES, 'portal'].sort());
    for (const app of apps) expect(MANIFESTS[app].licensed, app).toBe(app !== 'portal');
  });

  it('states every item the brief asks of a manifest', () => {
    for (const app of apps) {
      const m = MANIFESTS[app];
      // Data dependencies, standalone and integrated behavior, navigation, removal.
      for (const text of [m.name, m.owns, m.reads, m.standalone, m.routes_nav, m.on_removal])
        expect(text.trim().length, app).toBeGreaterThan(10);
      expect(m.routes_nav, app).toMatch(/\//);
      expect(m.requires.length, app).toBeGreaterThan(0);
      for (const id of m.enhancesWith) expect(m.provides, `${app} ${id}`).toContain(id);
      // Activation, deactivation and the history rule.
      for (const text of [m.lifecycle.activates, m.lifecycle.deactivates, m.lifecycle.history])
        expect(text.trim().length, app).toBeGreaterThan(10);
      expect(m.lifecycle.activation, app).toBe(m.licensed ? 'entitlement' : 'always');
      expect(m.lifecycle.deactivation, app).toBe(m.licensed ? 'view_only' : 'never');
    }
    // Entitlement and permissions: a licensed app has its own switch and rights bound to it.
    for (const app of licensed) {
      expect(MANIFESTS[app].provides, app).toContain(`${app}.app`);
      const rights = permissionsOf(app);
      expect(
        rights.some((p) => p.capability === `${app}.app`),
        app,
      ).toBe(true);
      expect(
        rights.some((p) => isRead(p.id)),
        app,
      ).toBe(true);
      expect(
        rights.some((p) => !isRead(p.id)),
        app,
      ).toBe(true);
    }
  });

  it('names code that exists for every lifecycle rule and gate', () => {
    const cited = new Set<string>();
    for (const app of apps) {
      const m = MANIFESTS[app];
      for (const ref of [m.lifecycle.rule, m.lifecycle.gate]) {
        if (m.licensed) expect(ref, app).toMatch(/^(apps|packages)\/.+#\w+$/);
        else expect(ref, app).toBeNull();
        if (ref) cited.add(ref);
      }
      for (const ref of m.on_removal.match(/(apps|packages)\/[\w./()[\]-]+#\w+/g) ?? []) cited.add(ref);
      // A line number goes stale with the next edit: the removal rule cites a symbol.
      expect(m.on_removal, app).not.toMatch(/\.ts:\d/);
    }
    expect(cited.size).toBeGreaterThanOrEqual(licensed.length + 1);
    for (const ref of cited) {
      const [path, symbol] = ref.split('#') as [string, string];
      const file = new URL(path, ROOT);
      expect(existsSync(file), ref).toBe(true);
      expect(readFileSync(file, 'utf8'), ref).toMatch(new RegExp(`\\b${symbol}\\b`));
    }
  });
});

describe('CAP-05 activation and deactivation, through the entitlement rule', () => {
  const cases: [string, ModuleEntitlement | null, 'full' | 'read_only' | 'off'][] = [
    ['no row', null, 'off'],
    ['active', row('active', days(20)), 'full'],
    ['trial running', row('trialing', days(3)), 'full'],
    ['trial ended', row('trialing', days(-1)), 'read_only'],
    ['payment late, inside the grace days', row('past_due', days(1 - GRACE_DAYS)), 'full'],
    ['payment late, past the grace days', row('past_due', days(-GRACE_DAYS - 1)), 'read_only'],
    ['canceled, paid time left', row('canceled', days(5)), 'full'],
    ['canceled, plan ended', row('canceled', days(-5)), 'read_only'],
    ['revoked by staff', row('canceled', days(5), 'manual'), 'off'],
  ];

  it.each(cases)('%s', (_name, entitlement, expected) => {
    for (const app of licensed) {
      const state = STATE[moduleAccess(entitlement, NOW)];
      // Alone in the plan: an app never needs a sibling to turn on (standalone).
      const alone = tenantWith(app, state, 'locked');
      expect(availability(alone, MODULES, `${app}.app`), app).toBe(expected);
      for (const other of licensed.filter((m) => m !== app))
        expect(availability(alone, MODULES, `${other}.app`), `${app} must not turn on ${other}`).toBe('off');
      // With every sibling in the plan: this app's state never changes a sibling's own switch.
      const together = tenantWith(app, state, 'full');
      for (const other of licensed.filter((m) => m !== app))
        expect(availability(together, MODULES, `${other}.app`), `${app} must not change ${other}`).toBe(
          'full',
        );
    }
  });

  it('activates everything an app provides by itself, and nothing that needs a sibling', () => {
    for (const app of licensed) {
      const alone = tenantWith(app, 'full', 'locked');
      for (const id of MANIFESTS[app].provides as readonly CapabilityId[]) {
        const def: Capability = CAPABILITIES[id];
        const needsSibling = def.requires.some((r) => (typeof r === 'string' ? r !== app : !r.includes(app)));
        const expected = needsSibling || def.planned || def.optIn ? 'off' : 'full';
        expect(availability(alone, MODULES, id), id).toBe(expected);
      }
    }
  });

  it('keeps history readable in view only: every read is let through the plan, every change is refused', () => {
    for (const app of licensed) {
      const actor = everyRight(app);
      const own = permissionsOf(app).filter((p) => p.capability === `${app}.app`);
      expect(own.length, app).toBeGreaterThan(0);
      for (const { id } of own) {
        const full = canAccess(tenantWith(app, 'full'), actor, { permission: id });
        expect(full.allow || full.layer !== 'entitlement', id).toBe(true);
        const viewOnly = canAccess(tenantWith(app, 'view_only'), actor, { permission: id });
        if (isRead(id)) expect(viewOnly.allow || viewOnly.layer !== 'entitlement', id).toBe(true);
        else expect(viewOnly, id).toMatchObject({ allow: false, status: 402, code: 'plan.read_only' });
        const locked = canAccess(tenantWith(app, 'locked'), actor, { permission: id });
        expect(locked, id).toMatchObject({ allow: false, status: 402, code: 'plan.locked' });
      }
    }
  });

  it('degrades what siblings built on a deactivated app, and never leaves a write open on it', () => {
    for (const app of licensed) {
      for (const state of ['view_only', 'locked'] as const) {
        const org = tenantWith(app, state);
        for (const [id, def] of Object.entries<Capability>(CAPABILITIES)) {
          if (def.planned || def.optIn) continue;
          const needs = def.requires.some((r) =>
            typeof r === 'string' ? r === app : r.length === 1 && r[0] === app,
          );
          if (!needs) continue;
          const level = availability(org, MODULES, id as CapabilityId);
          if (state === 'locked') expect(level, id).toBe('off');
          else if (def.writes === app || def.closesFallback) expect(level, id).toBe('off');
          else expect(level, id).toBe('read_only');
        }
      }
    }
  });

  it('keeps the Portal on with nothing in the plan', () => {
    const empty: Tenant = { orgId: 'org', entitlements: {}, settings: {} };
    for (const id of MANIFESTS.portal.provides) {
      const def: Capability = CAPABILITIES[id];
      expect(availability(empty, [], id), id).toBe(def.requires.length ? 'off' : 'full');
    }
  });
});
