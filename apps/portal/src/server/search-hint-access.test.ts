/** CFG-10, N-15: with Core roles on, Pulse client names need the Pulse read permission. */
import { expect, it, vi } from 'vitest';
import type { RoleAssignment } from '@kitstak/permissions';

vi.mock('@/server/portal-permissions', () => ({ portalAllows: () => Promise.resolve(false) }));
const { searchHintAccess } = await import('./search-hint-access');

const grant = (...permissions: string[]) => [{ permissions }] as unknown as RoleAssignment[];
const pulseFor = async (live: boolean, grants?: RoleAssignment[]) =>
  (await searchHintAccess({ id: 'org', roleString: 'member' }, 'user', { live, grants })).pulse;

it('shows Pulse clients only with the read permission, and only while Pulse is live', async () => {
  expect(await pulseFor(true, grant('pulse.workspace.read'))).toBe(true);
  expect(await pulseFor(false, grant('pulse.workspace.read'))).toBe(false);
  expect(await pulseFor(true, grant('pulse.jobs.read'))).toBe(false);
  expect(await pulseFor(true, [])).toBe(false);
});

it('leaves it to the tile while the app does not use Core roles', async () => {
  expect(await pulseFor(true)).toBe(true);
});
