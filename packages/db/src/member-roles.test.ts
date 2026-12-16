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
  FIELD_DENY_ID_MAX,
  ROLE_APPS,
  ROLE_DENIES_MAX,
  RoleStoreError,
  assignmentCovers,
  createCustomRole,
  customAssignment,
  deniesFor,
  grantsFor,
  isOwnerTemplate,
  normalizeScopes,
  parseScopes,
  permissionsNotReached,
  removeRole,
  roleAppOf,
  templateAssignment,
  templateFor,
  type Executor,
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

describe('permissionsNotReached', () => {
  const grantor = (assignments: readonly RoleAssignment[], appOwner = false): Grantor => ({
    principal: { kind: 'session', userId: 'u', orgId: 'o', assignments },
    orgOwnerOrAdmin: true,
    appOwner,
    freshSession: true,
  });
  const lead = assignTemplate('crew.lead').permissions;
  const siteA = grantor([assignTemplate('crew.supervisor', { site: ['a'] })]);
  const operator = assignTemplate('wms.operator').permissions;
  const viewer = new Set(assignTemplate('wms.viewer').permissions);
  const operatorOnly = operator.filter((p) => !viewer.has(p));

  it('lets a grantor give a permission only at places they reach', () => {
    expect(permissionsNotReached(siteA, 'crew', lead, { site: ['a'] })).toEqual([]);
    expect(permissionsNotReached(siteA, 'crew', lead, { site: [] })).toEqual([]);
    expect(permissionsNotReached(siteA, 'crew', lead, {})).toEqual([]);
    expect(permissionsNotReached(siteA, 'crew', lead, { site: ['a', 'b'] })).toEqual([...lead]);
    expect(permissionsNotReached(siteA, 'crew', lead, { site: 'all' })).toEqual([...lead]);
    // A kind the grantor's assignment does not name covers nothing, as in inScope().
    expect(permissionsNotReached(siteA, 'crew', lead, { facility: ['a'] })).toEqual([...lead]);
    expect(permissionsNotReached(siteA, 'crew', lead, { facility: [] })).toEqual([]);
  });

  it('never adds up scopes across assignments', () => {
    const two = grantor([
      assignTemplate('crew.supervisor', { site: ['a'] }),
      assignTemplate('crew.supervisor', { site: ['b'] }),
      assignTemplate('wms.admin', { site: 'all' }),
    ]);
    expect(permissionsNotReached(two, 'crew', lead, { site: ['a'] })).toEqual([]);
    expect(permissionsNotReached(two, 'crew', lead, { site: ['b'] })).toEqual([]);
    expect(permissionsNotReached(two, 'crew', lead, { site: ['a', 'b'] })).toEqual([...lead]);
    expect(permissionsNotReached(two, 'crew', lead, { site: 'all' })).toEqual([...lead]);
    expect(
      permissionsNotReached(grantor([assignTemplate('crew.admin', { site: 'all' })]), 'crew', lead, {
        site: 'all',
      }),
    ).toEqual([]);
  });

  it('takes each permission from an assignment that grants it, not from a wider one that does not', () => {
    // A manager at W1 who is a viewer at every warehouse gives operator permissions at W1 only.
    const managerAtW1 = grantor([
      assignTemplate('wms.manager', { warehouse: ['w1'] }),
      assignTemplate('wms.viewer', { warehouse: 'all' }),
    ]);
    expect(operatorOnly.length).toBeGreaterThan(0);
    expect(permissionsNotReached(managerAtW1, 'wms', operator, { warehouse: ['w1'] })).toEqual([]);
    expect(permissionsNotReached(managerAtW1, 'wms', operator, { warehouse: 'all' })).toEqual([
      ...new Set(operatorOnly),
    ]);
    // The viewer permissions themselves are reached everywhere.
    expect(permissionsNotReached(managerAtW1, 'wms', [...viewer], { warehouse: 'all' })).toEqual([]);
  });

  it('needs one assignment that covers every kind at once', () => {
    const split = grantor([
      assignTemplate('wms.manager', { warehouse: ['w1'], client: 'all' }),
      assignTemplate('wms.manager', { warehouse: 'all', client: ['c1'] }),
    ]);
    expect(permissionsNotReached(split, 'wms', operator, { warehouse: 'all', client: 'all' })).toEqual([
      ...new Set(operator),
    ]);
    expect(permissionsNotReached(split, 'wms', operator, { warehouse: ['w1'], client: 'all' })).toEqual([]);
    expect(permissionsNotReached(split, 'wms', operator, { warehouse: 'all', client: ['c1'] })).toEqual([]);
    expect(permissionsNotReached(split, 'wms', operator, { warehouse: ['w2'], client: ['c2'] })).toEqual([
      ...new Set(operator),
    ]);
  });

  it('ignores other apps, and lets an app owner reach everything', () => {
    const otherApp = grantor([assignTemplate('wms.admin', { site: 'all' })]);
    expect(permissionsNotReached(otherApp, 'crew', lead, {})).toEqual([...lead]);
    expect(permissionsNotReached(grantor([], true), 'crew', lead, { site: 'all' })).toEqual([]);
    expect(permissionsNotReached(grantor([]), 'crew', [], { site: 'all' })).toEqual([]);
  });

  it('reads one assignment the way covers() does', () => {
    const a = assignTemplate('crew.lead', { site: ['a', 'b'], crew: 'all', facility: [] });
    expect(assignmentCovers(a, { site: ['b'], crew: ['x'] })).toBe(true);
    expect(assignmentCovers(a, { crew: 'all', facility: [] })).toBe(true);
    expect(assignmentCovers(a, { facility: ['f'] })).toBe(false);
    expect(assignmentCovers(a, { site: 'all' })).toBe(false);
    // An inherited property is not a scope the assignment names.
    expect(assignmentCovers(a, { constructor: ['x'] })).toBe(false);
  });
});

describe('writes before the database', () => {
  const owner: Grantor = {
    principal: {
      kind: 'session',
      userId: '00000000-0000-4000-8000-000000000001',
      orgId: '00000000-0000-4000-8000-000000000002',
      assignments: [assignTemplate('wms.admin')],
    },
    orgOwnerOrAdmin: true,
    appOwner: true,
    freshSession: true,
  };
  const failing = (error: unknown): Executor => ({
    execute: () => Promise.reject(error),
    transaction: () => Promise.reject(error),
  });
  const untouched: Executor = {
    execute: () => {
      throw new Error('no query expected');
    },
    transaction: () => {
      throw new Error('no transaction expected');
    },
  };
  const create = (denies: string[]) =>
    createCustomRole(untouched, {
      orgId: owner.principal.orgId,
      app: 'wms',
      label: 'Capped',
      permissions: [],
      denies,
      grantor: owner,
    });

  it('caps the restrictions a role can carry, and their length', async () => {
    const many = Array.from({ length: ROLE_DENIES_MAX + 1 }, (_, i) => `wms.field_${i}`);
    await expect(create(many)).rejects.toMatchObject({ code: 'INVALID' });
    await expect(create(['wms.' + 'a'.repeat(FIELD_DENY_ID_MAX)])).rejects.toMatchObject({ code: 'INVALID' });
    // Duplicates count once.
    await expect(
      create(Array.from({ length: ROLE_DENIES_MAX + 5 }, () => 'wms.carrier_cost')),
    ).rejects.toThrow('no transaction expected');
  });

  it('reports a concurrent last-admin departure as a refused edit', async () => {
    const cause = { code: '23514', constraint_name: 'active_product_owner' };
    await expect(
      removeRole(failing(new Error('role write failed', { cause })), {
        orgId: owner.principal.orgId,
        id: '00000000-0000-4000-8000-000000000003',
        grantor: owner,
      }),
    ).rejects.toMatchObject({
      code: 'REFUSED',
      message: 'Keep at least one active administrator for this app.',
    });
  });

  it('turns a deadlock into a readable error', async () => {
    for (const code of ['40P01', '40001']) {
      const error = await removeRole(failing(Object.assign(new Error('deadlock detected'), { code })), {
        orgId: owner.principal.orgId,
        id: '00000000-0000-4000-8000-000000000003',
        grantor: owner,
      }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RoleStoreError);
      expect(error).toMatchObject({ code: 'BUSY' });
    }
  });
});
