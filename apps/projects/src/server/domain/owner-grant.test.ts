/**
 * The common rule for sensitive permissions on the project owner role (AZ-22, PERMISSION_REGISTRY.md section
 * 5.7). Pure: no database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assignTemplate } from '@kitstak/permissions';
import type { DomainContext } from './_shared';
import { assertOwnerGrant } from './owner-grant';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const core = (role: string) => [assignTemplate('core.' + role)];
const actor = (extra: Partial<DomainContext> = {}): DomainContext => ({
  orgId: 'org',
  orgSlug: 'org',
  userId: 'me',
  userName: 'Me',
  orgRole: 'admin',
  coreAssignments: core('admin'),
  assignments: [assignTemplate('projects.admin', { project: 'all' })],
  signedInAt: new Date(),
  actorKind: 'user',
  ...extra,
});
type Grants = Parameters<typeof assertOwnerGrant>[3];
const owner: Grants = [{ userId: 'them', role: 'owner' }];
const grant = (
  ctx: DomainContext,
  held: Parameters<typeof assertOwnerGrant>[2] = 'owner',
  grants: Grants = owner,
) => assertOwnerGrant(ctx, PROJECT, held, grants);

afterEach(() => vi.unstubAllEnvs());

describe('assertOwnerGrant with Core roles', () => {
  const on = () => vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,projects');

  it('lets an organization admin who owns the project and signed in recently make an owner', () => {
    on();
    expect(() => grant(actor())).not.toThrow();
    expect(() => grant(actor({ coreAssignments: core('owner'), orgRole: 'owner' }))).not.toThrow();
  });

  it('asks for a recent sign in', () => {
    on();
    expect(() => grant(actor({ signedInAt: new Date(Date.now() - 16 * 60_000) }))).toThrow(/sign in again/);
    expect(() => grant(actor({ signedInAt: null }))).toThrow(/sign in again/);
  });

  it('asks for an organization owner or admin', () => {
    on();
    const member = actor({
      orgRole: 'member',
      coreAssignments: core('member'),
      assignments: [assignTemplate('projects.member', { project: 'all' })],
    });
    expect(() => grant(member)).toThrow(/organization owner or admin/);
  });

  it('asks that the grantor owns the project', () => {
    on();
    expect(() => grant(actor(), 'editor')).toThrow(/project owner/);
  });

  it('never lets an automation, an integration or a job make an owner', () => {
    on();
    for (const actorKind of ['automation', 'integration', 'system'] as const)
      expect(() => grant(actor({ actorKind }))).toThrow(/signed in person/);
  });

  it('leaves the roles that hold nothing sensitive, and your own owner row, alone', () => {
    on();
    const stale = actor({ signedInAt: null, coreAssignments: core('member'), orgRole: 'member' });
    for (const role of ['editor', 'commenter', 'viewer'] as const)
      expect(() => grant(stale, 'owner', [{ userId: 'them', role }])).not.toThrow();
    expect(() => grant(stale, 'owner', [{ userId: 'me', role: 'owner' }])).not.toThrow();
    expect(() =>
      grant(stale, 'owner', [
        { userId: 'me', role: 'owner' },
        { userId: 'them', role: 'owner' },
      ]),
    ).toThrow();
  });
});

describe('assertOwnerGrant with the earlier role model', () => {
  it('changes nothing until Projects reads Core roles', () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm');
    const member = actor({ signedInAt: null, coreAssignments: core('member'), orgRole: 'member' });
    expect(() => grant(member)).not.toThrow();
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    expect(() => grant(member)).not.toThrow();
  });
});
