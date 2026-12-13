/**
 * The pure parts of the shared role tables (drizzle/0022_core_roles.sql): the app list matches the SQL and the
 * permissions package, and rows turn into assignments that deny by default and never cross apps (PR-5, PR-6, PR-7).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPS,
  TEMPLATES,
  assignTemplate,
  homeApp,
  type Grantor,
  type RoleAssignment,
} from '@kitstak/permissions';
import { describe, expect, it } from 'vitest';
import {
  FIELD_DENY_ID,
  ROLE_APPS,
  RoleStoreError,
  customAssignment,
  deniesFor,
  grantsFor,
  isOwnerTemplate,
  normalizeScopes,
  parseScopes,
  roleAppOf,
  scopesNotHeld,
  templateAssignment,
  templateFor,
} from './member-roles';

const root = path.dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(path.resolve(root, '../drizzle/0022_core_roles.sql'), 'utf8');
const journal = JSON.parse(readFileSync(path.resolve(root, '../drizzle/meta/_journal.json'), 'utf8')) as {
  entries: { idx: number; tag: string }[];
};

describe('role apps', () => {
  it('are the home apps of @kitstak/permissions', () => {
    expect([...ROLE_APPS].sort()).toEqual([...new Set(APPS.map(homeApp))].sort());
  });

  it('cover every template', () => {
    for (const t of TEMPLATES) expect(ROLE_APPS).toContain(homeApp(t.app));
  });

  it('match both app CHECKs of the migration', () => {
    for (const name of ['roles_app_check', 'member_roles_app_check']) {
      const match = new RegExp(`"${name}" CHECK \\("app" IN \\(([^)]*)\\)\\)`).exec(migration);
      expect(match, name).not.toBeNull();
      const listed = [...match![1]!.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
      expect(listed, name).toEqual([...ROLE_APPS]);
    }
  });

  it('read Portal as Core and refuse an unknown app', () => {
    expect(roleAppOf('portal')).toBe('core');
    expect(roleAppOf('ledger')).toBe('ledger');
    expect(roleAppOf('billing')).toBeNull();
  });

  it('is in the journal after 0021', () => {
    const tags = journal.entries.map((e) => e.tag);
    expect(tags.indexOf('0022_core_roles')).toBe(tags.indexOf('0021_core_entitlement_module_owner') + 1);
  });
});

describe('rows to assignments', () => {
  it('keeps only registry permissions of the role app (PR-5)', () => {
    expect(
      grantsFor('ledger', [
        'ledger.invoices.write',
        'ledger.invoices.write',
        'crew.people.read',
        'ledger.nothing.here',
        'not an id',
        42,
      ]),
    ).toEqual(['ledger.invoices.write']);
    // A Portal permission belongs to Core, as in effectivePermissions().
    expect(grantsFor('core', ['portal.setup.manage', 'core.org.read'])).toEqual([
      'core.org.read',
      'portal.setup.manage',
    ]);
    expect(grantsFor('ledger', ['portal.setup.manage'])).toEqual([]);
  });

  it('keeps well formed denies of the role app', () => {
    expect(FIELD_DENY_ID.test('wms.carrier_cost')).toBe(true);
    expect(
      deniesFor('wms', ['wms.carrier_cost', 'crew.pay', 'wms.Bad', 'wms.a.b', 'wms.carrier_cost']),
    ).toEqual(['wms.carrier_cost']);
  });

  it('drops unknown, cross app and record templates', () => {
    expect(templateAssignment('ledger', 'ledger.nope')).toBeNull();
    expect(templateAssignment('crew', 'ledger.bookkeeper')).toBeNull();
    expect(templateFor('projects', 'projects.project_owner')).toBeNull();
    const bookkeeper = templateAssignment('ledger', 'ledger.bookkeeper', { facility: 'all' });
    expect(bookkeeper).toMatchObject({
      app: 'ledger',
      role: 'ledger.bookkeeper',
      scopes: { facility: 'all' },
    });
    expect(bookkeeper!.permissions.every((p) => p.startsWith('ledger.'))).toBe(true);
    expect(templateAssignment('core', 'core.member')).not.toBeNull();
  });

  it('builds a custom role from its grant and deny rows', () => {
    const assignment = customAssignment('wms', 'r1', [
      { permission: 'wms.carrier_cost', effect: 'deny' },
      { permission: 'ledger.invoices.write', effect: 'grant' },
      { permission: 'wms.unknown.thing', effect: 'grant' },
      { permission: 'wms.carrier_cost', effect: 'grant' },
    ]);
    expect(assignment).toEqual({
      app: 'wms',
      role: 'custom:r1',
      permissions: [],
      denies: ['wms.carrier_cost'],
    });
  });

  it('knows owner templates', () => {
    expect(isOwnerTemplate('ledger.owner')).toBe(true);
    expect(isOwnerTemplate('core.owner')).toBe(true);
    expect(isOwnerTemplate('ledger.admin')).toBe(false);
  });
});

describe('scopes (PR-6)', () => {
  it('reads stored scopes defensively: anything but all or a list is none', () => {
    expect(parseScopes({})).toBeUndefined();
    expect(parseScopes(null)).toBeUndefined();
    expect(parseScopes('[]')).toBeUndefined();
    expect(parseScopes('{"site":["a","a"],"customer":"all"}')).toEqual({ site: ['a'], customer: 'all' });
    expect(parseScopes({ site: 'a', crew: [1, 'b'], facility: [] })).toEqual({
      site: [],
      crew: ['b'],
      facility: [],
    });
  });

  it('checks scopes before they are stored', () => {
    expect(normalizeScopes(undefined)).toEqual({});
    expect(normalizeScopes({ site: ['a', 'a', 'b'], customer: 'all', crew: [] })).toEqual({
      site: ['a', 'b'],
      customer: 'all',
      crew: [],
    });
    for (const bad of [
      { Site: 'all' },
      { site: 'some' },
      { site: [''] },
      { site: [1] },
      [] as unknown,
    ] as unknown[])
      expect(() => normalizeScopes(bad as never)).toThrow(RoleStoreError);
  });
});

describe('scopesNotHeld', () => {
  const grantor = (assignments: readonly RoleAssignment[], appOwner = false): Grantor => ({
    principal: { kind: 'session', userId: 'u', orgId: 'o', assignments },
    orgOwnerOrAdmin: true,
    appOwner,
    freshSession: true,
  });
  const siteA = grantor([assignTemplate('crew.supervisor', { site: ['a'] })]);

  it('lets a grantor give a role only at places they reach', () => {
    expect(scopesNotHeld(siteA, 'crew', { site: ['a'] })).toEqual([]);
    expect(scopesNotHeld(siteA, 'crew', { site: [] })).toEqual([]);
    expect(scopesNotHeld(siteA, 'crew', { site: ['a', 'b'] })).toEqual(['site']);
    expect(scopesNotHeld(siteA, 'crew', { site: 'all' })).toEqual(['site']);
    expect(scopesNotHeld(siteA, 'crew', { facility: ['a'] })).toEqual(['facility']);
  });

  it('adds up every assignment in the app, and ignores other apps', () => {
    const two = grantor([
      assignTemplate('crew.supervisor', { site: ['a'] }),
      assignTemplate('crew.lead', { site: ['b'] }),
      assignTemplate('wms.admin', { site: 'all' }),
    ]);
    expect(scopesNotHeld(two, 'crew', { site: ['a', 'b'] })).toEqual([]);
    expect(scopesNotHeld(two, 'crew', { site: 'all' })).toEqual(['site']);
    expect(
      scopesNotHeld(grantor([assignTemplate('crew.admin', { site: 'all' })]), 'crew', { site: 'all' }),
    ).toEqual([]);
  });

  it('lets an app owner give any scope, and a role with no scope needs none', () => {
    expect(scopesNotHeld(grantor([], true), 'crew', { site: 'all' })).toEqual([]);
    expect(scopesNotHeld(grantor([]), 'crew', {})).toEqual([]);
  });
});
