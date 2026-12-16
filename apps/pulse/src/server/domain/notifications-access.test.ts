import { expect, it, vi } from 'vitest';
import { listNotifications } from './notifications';

const mocks = vi.hoisted(() => ({ select: vi.fn(), access: vi.fn() }));
vi.mock('@/server/db', () => ({ db: { select: mocks.select } }));
vi.mock('@/server/db/scope', () => ({ scoped: (fn: unknown) => fn }));
vi.mock('./access', () => ({ pulseAccessFor: mocks.access }));

it.each([
  { role: 'none', seesMoneySwitch: false },
  { role: 'owner', seesMoneySwitch: true, assignments: [] },
])('returns an empty inbox before querying when Core denies pulse:read for $role', async (access) => {
  mocks.access.mockResolvedValueOnce(access);
  const result = await listNotifications({
    orgId: 'fixture',
    orgSlug: 'fixture',
    userId: 'reader',
    userName: 'Reader',
    orgRole: 'member',
    actorKind: 'user',
  });
  expect(result).toEqual([]);
  expect(mocks.select).not.toHaveBeenCalled();
});
