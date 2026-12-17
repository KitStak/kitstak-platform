import { beforeEach, expect, it, vi } from 'vitest';

const { grants, disabled } = vi.hoisted(() => ({ grants: vi.fn(), disabled: vi.fn() }));
vi.mock('@kitstak/db/member-roles', () => ({ coreAccess: grants }));
vi.mock('@kitstak/entitlements', () => ({ disabledFeatures: disabled }));
vi.mock('./db', () => ({ db: {} }));
import { portalAllows, portalGrant } from './portal-permissions';

const org = { id: 'a', roleString: 'owner' };
const assignments = [
  { app: 'core', role: 'core.owner', permissions: ['portal.setup.manage', 'core.org.update'] },
] as const;
const actor = { kind: 'session', userId: 'user', orgId: org.id, assignments } as const;

beforeEach(() => {
  grants.mockReset().mockResolvedValue({ assignments });
  disabled.mockReset().mockResolvedValue(new Set());
});

it('reads current settings per request and refuses only the disabled capability', async () => {
  expect(await portalAllows(org, actor.userId, 'portal.setup.manage')).toBe(true);
  disabled.mockResolvedValue(new Set(['portal.setup_guide']));
  expect(await portalAllows(org, actor.userId, 'portal.setup.manage')).toBe(false);
  expect(await portalAllows(org, actor.userId, 'core.org.update')).toBe(true);
  disabled.mockResolvedValue(new Set());
  expect(await portalAllows(org, actor.userId, 'portal.setup.manage')).toBe(true);
  grants.mockResolvedValue({ assignments: [] });
  expect(await portalAllows(org, actor.userId, 'portal.setup.manage')).toBe(false);
});

it('keeps the active tenant, product gates and identity separate from Portal grants', () => {
  expect(portalGrant(actor, 'other', new Set(), 'core.org.update')).toBe(false);
  expect(portalGrant(actor, org.id, new Set(), 'ledger.payables.read')).toBe(false);
  expect(portalGrant({ ...actor, userId: '' }, org.id, new Set(), 'core.org.update')).toBe(false);
});
