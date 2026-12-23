import { describe, expect, it, vi } from 'vitest';
import { seededAccountsInFix } from '@kitstak/db/seeded-accounts';

vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/db/scope', () => ({ asSystem: vi.fn() }));

/**
 * F-144: deploy/data-fixes/2026-12-23-f144-seeded-accounts-list.sql switches off the demo sign ins
 * in production. Its list must be exactly the sign ins this seed creates (`ensureCrewOnlyOrg`: one
 * user per CREW_ONLY_PEOPLE entry, members of CREW_ONLY_SLUG). The other Crew seeds create no
 * sign in: they read the members the WMS and CRM seeds made.
 */
describe('the Crew demo sign ins and the F-144 data fix list', () => {
  it('are the same accounts in the same organization', async () => {
    const { CREW_ONLY_PEOPLE, CREW_ONLY_SLUG } = await import('./small-org-setup');
    const seeded = CREW_ONLY_PEOPLE.map((person) => ({
      email: person.email,
      name: person.name,
      orgSlug: CREW_ONLY_SLUG,
      source: 'crew',
    }));
    const byEmail = (a: { email: string }, b: { email: string }) => a.email.localeCompare(b.email);
    expect(seededAccountsInFix('crew').sort(byEmail)).toEqual([...seeded].sort(byEmail));
  });
});
