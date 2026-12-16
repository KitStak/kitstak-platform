import { describe, expect, it } from 'vitest';
import type { DomainContext } from './domain/_shared';
import { requirePermission } from './request-permission';

const ctx: DomainContext = {
  orgId: 'org',
  orgSlug: 'org',
  userId: 'user',
  userName: 'Name',
  orgRole: 'owner',
  actorKind: 'user',
};
const grant = { app: 'core', role: 'core.member', permissions: ['core.org.read'] } as const;

describe('Projects request permission', () => {
  it('never derives a revoked Core grant from the Projects role', async () => {
    await expect(requirePermission(ctx, 'core.org.read', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      requirePermission({ ...ctx, orgRole: 'guest', coreAssignments: [] }, 'core.org.read', {}),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      requirePermission({ ...ctx, orgRole: 'guest', coreAssignments: [grant] }, 'core.org.read', {}),
    ).resolves.toBeUndefined();
  });
  it('denies omitted permission and unrelated grants before invoking a handler', async () => {
    await expect(
      requirePermission({ ...ctx, coreAssignments: [grant] }, undefined as never, {}),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      requirePermission(
        { ...ctx, coreAssignments: [{ ...grant, permissions: ['core.members.read'] }] },
        'core.org.read',
        {},
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

it('T-08 rejects revoked Projects access even when the Core membership remains live', async () => {
  const reader = { ...ctx, coreAssignments: [grant] };
  const guest = {
    app: 'projects',
    role: 'projects.guest',
    permissions: [],
    scopes: { project: 'all' },
  } as const;
  for (const assignments of [
    [],
    [grant],
    [{ ...guest, scopes: { project: [] } }],
    [{ ...guest, role: 'custom:empty' }],
  ]) {
    await expect(requirePermission({ ...reader, assignments }, 'core.org.read', {})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  }
  await expect(
    requirePermission({ ...reader, assignments: [guest] }, 'core.org.read', {}),
  ).resolves.toBeUndefined();
});
