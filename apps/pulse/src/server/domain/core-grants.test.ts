import { expect, it } from 'vitest';
import { projectPulseAccess, SYSTEM_ACCESS } from './access';
import { pulseAllows } from '@kitstak/pulse-bridge/authorize';

it('drops the old Pulse owner after revocation and unions explicit, custom and field rules', () => {
  const access = projectPulseAccess(SYSTEM_ACCESS, [
    { app: 'pulse', role: 'pulse.viewer', permissions: ['pulse.money.read'] },
    { app: 'pulse', role: 'custom:x', permissions: ['pulse.wages.read'], denies: ['pulse.money'] },
  ]);
  expect(access.role).toBe('viewer');
  expect(access.seesMoney).toBe(false);
  expect(
    pulseAllows({ orgId: 'org', userId: 'user' }, 'viewer', true, 'canSeeMoney', access.assignments),
  ).toBe(false);
  expect(access.seesWages).toBe(true);
  const revoked = projectPulseAccess(SYSTEM_ACCESS, []);
  expect(revoked.role).toBe('none');
  expect(
    pulseAllows({ orgId: 'org', userId: 'user' }, 'owner', true, 'roles:manage', revoked.assignments),
  ).toBe(false);
});
