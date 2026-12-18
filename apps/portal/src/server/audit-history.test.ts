import { beforeEach, expect, it, vi } from 'vitest';
import { assignTemplate } from '@kitstak/permissions';
import { readHistory, eventLabel } from './audit-history';

const mocks = vi.hoisted(() => ({
  org: vi.fn(),
  core: vi.fn(),
  plan: vi.fn(),
  list: vi.fn(),
  grants: vi.fn(),
}));
vi.mock('./session', () => ({
  requirePageSession: async () => ({ user: { id: 'u' }, session: { activeOrganizationId: 'a' } }),
}));
vi.mock('./orgs', () => ({ resolveActiveOrg: mocks.org }));
vi.mock('./entitlements', () => ({ getOrgPlan: mocks.plan }));
vi.mock('./db', () => ({ db: {} }));
vi.mock('./app-access', () => ({ launcherGrants: mocks.grants, readLauncherAppRoles: async () => ({}) }));
vi.mock('@kitstak/db/member-roles', () => ({ coreAccess: mocks.core }));
vi.mock('@kitstak/db/audit', async (original) => ({
  ...(await original<typeof import('@kitstak/db/audit')>()),
  listAudit: mocks.list,
}));
const org = { id: 'a', roleString: 'owner', name: 'A' };
const cursor = 'd1b9df74-10a1-475c-8ba7-d40696c2581b';
const modules = [{ module: 'crm', entitled: true, plan: { access: 'full' } }];
beforeEach(() => {
  mocks.org.mockResolvedValue(org);
  mocks.core.mockResolvedValue({ assignments: [assignTemplate('core.owner')] });
  mocks.plan.mockResolvedValue({ modules, disabled: new Set() });
  mocks.grants.mockResolvedValue(new Map([['crm', [assignTemplate('crm.owner')]]]));
  mocks.list.mockReset().mockResolvedValue({ events: [], nextCursor: null });
});
it('uses the active organization and the requested authorized source for each page', async () => {
  mocks.org.mockResolvedValue({ ...org, roleString: 'admin' });
  mocks.core.mockResolvedValue({ assignments: [assignTemplate('core.admin')] });
  expect((await readHistory({ source: 'crm', before: cursor }))?.sources).toEqual(['core', 'portal', 'crm']);
  expect(mocks.list).toHaveBeenCalledWith({}, { orgId: 'a', source: 'crm', before: cursor, limit: 25 });
});
it('rejects removed, suspended, viewer, switched and unprivileged members before reading', async () => {
  for (const active of [
    null,
    { ...org, roleString: 'owner,deactivated:member' },
    { ...org, roleString: 'viewer' },
    { ...org, id: 'b' },
  ]) {
    mocks.org.mockResolvedValue(active);
    expect(await readHistory({})).toBeNull();
  }
  mocks.org.mockResolvedValue(org);
  for (const assignments of [
    [],
    [assignTemplate('core.viewer')],
    [{ ...assignTemplate('core.admin'), role: 'custom' }],
  ]) {
    mocks.core.mockResolvedValue({ assignments });
    expect(await readHistory({})).toBeNull();
  }
  expect(mocks.list).not.toHaveBeenCalled();
});
it('checks the plan, app switch and unscoped audit grant even on direct links', async () => {
  for (const grants of [
    [],
    [assignTemplate('crm.owner', { project: ['one'] })],
    [{ ...assignTemplate('crm.owner'), permissions: ['crm.boards.read'] }],
  ]) {
    mocks.grants.mockResolvedValue(new Map([['crm', grants]]));
    expect(await readHistory({ source: 'crm' })).toBeNull();
  }
  mocks.grants.mockResolvedValue(new Map([['crm', [assignTemplate('crm.owner')]]]));
  mocks.plan.mockResolvedValue({ modules, disabled: new Set(['crm.app']) });
  expect(await readHistory({ source: 'crm' })).toBeNull();
  mocks.plan.mockResolvedValue({ modules: [{ ...modules[0], entitled: false }], disabled: new Set() });
  expect(await readHistory({ source: 'crm' })).toBeNull();
  expect(mocks.list).not.toHaveBeenCalled();
});
it('rejects ambiguous sources and invalid cursors without a database read', async () => {
  for (const params of [
    { source: ['core', 'portal'] },
    { source: 'unknown' },
    { before: [cursor, cursor] },
    { before: 'invalid' },
  ])
    expect(await readHistory(params)).toBeNull();
  expect(mocks.list).not.toHaveBeenCalled();
});
it('exposes only display fields and refuses mismatched results', async () => {
  const event = {
    orgId: 'a',
    source: 'core',
    actorId: null,
    entityId: 'private-id',
    at: '2026-01-01T00:00:00Z',
    action: 'member.update',
    entityType: 'member',
    changes: ['role', 'private-key'],
  };
  mocks.list.mockResolvedValue({ events: [event], nextCursor: cursor });
  expect((await readHistory({}))?.page).toEqual({
    nextCursor: cursor,
    entries: [{ at: event.at, action: 'Membership updated', actor: 'No actor recorded', fields: 'Role' }],
  });
  for (const mismatch of [{ orgId: 'b' }, { source: 'crm' }]) {
    mocks.list.mockResolvedValue({ events: [{ ...event, ...mismatch }] });
    expect(await readHistory({})).toBeNull();
  }
  mocks.list.mockRejectedValue(new Error('private failure'));
  expect((await readHistory({}))?.page).toBeNull();
});
it('describes identity, token and activity events without interpolating unknown codes', () => {
  expect(eventLabel('auth.sign_in', 'user')).toBe('Signed in');
  expect(eventLabel('auth.forbidden', 'organization')).toBe('Access denied');
  expect(eventLabel('api_token.authenticated', 'api_token')).toBe('API token authenticated');
  expect(eventLabel('activity.created', 'customer')).toBe('Customer created');
  expect(eventLabel('activity.updated', 'private type')).toBe('Record updated');
  expect(eventLabel('raw token', 'private type')).toBe('Activity recorded');
});

it('keeps only Core and Portal when no products are entitled', async () => {
  mocks.plan.mockResolvedValue({ modules: [], disabled: new Set() });
  expect((await readHistory({}))?.sources).toEqual(['core', 'portal']);
  expect(await readHistory({ source: 'crm' })).toBeNull();
  expect(mocks.list).toHaveBeenCalledTimes(1);
});

it.each([
  ['projects', 'projects.members.read', 'projects.workspace.manage'],
  ['crew', 'crew.workspace.read', 'crew.roles.manage'],
  ['pulse', 'pulse.workspace.read', 'pulse.roles.manage'],
  ['ledger', 'ledger.money.read', 'ledger.roles.manage'],
])('requires both read access and an unscoped admin grant on read-only %s', async (app, read, admin) => {
  const plan = { module: app, entitled: true, plan: { access: 'read_only' } };
  mocks.plan.mockResolvedValue({ modules: [plan], disabled: new Set() });
  const owner = assignTemplate(app + '.owner');
  mocks.grants.mockResolvedValue(new Map([[app, [owner]]]));
  expect((await readHistory({ source: app }))?.sources).toContain(app);
  mocks.plan.mockResolvedValue({ modules: [plan], disabled: new Set([app + '.app']) });
  expect(await readHistory({ source: app })).toBeNull();
  mocks.plan.mockResolvedValue({ modules: [plan], disabled: new Set() });
  for (const grants of [
    [{ ...owner, permissions: [read] }],
    [{ ...owner, permissions: [admin] }],
    [
      { ...owner, permissions: [read] },
      { ...owner, scopes: { project: ['one'] } },
    ],
  ]) {
    mocks.grants.mockResolvedValue(new Map([[app, grants]]));
    expect(await readHistory({ source: app })).toBeNull();
  }
  expect(mocks.list).toHaveBeenCalledTimes(1);
});
