/**
 * F-144: deploy/data-fixes/2026-12-23-f144-seeded-accounts-list.sql switches off the demo sign ins
 * in production. Its list must be exactly what the WMS seed creates (`seedAccess`: one user per
 * USER_SPECS entry, members of the platform organization `kitstak`). Add or remove a demo user and
 * this fails until the data fix list follows.
 */
import { describe, expect, it } from 'vitest';
import { seededAccountsInFix } from '@kitstak/db/seeded-accounts';
import { USER_SPECS } from '@/server/db/seed/access';
import { PLATFORM_ORG_SLUG } from '@/server/auth/credentials';

describe('the WMS demo sign ins and the F-144 data fix list', () => {
  it('are the same accounts in the same organization', () => {
    const seeded = USER_SPECS.map((spec) => ({
      email: spec.email,
      name: `${spec.firstName} ${spec.lastName}`,
      orgSlug: PLATFORM_ORG_SLUG,
      source: 'wms',
    }));
    const byEmail = (a: { email: string }, b: { email: string }) => a.email.localeCompare(b.email);
    expect(seededAccountsInFix('wms').sort(byEmail)).toEqual(seeded.sort(byEmail));
  });
});
