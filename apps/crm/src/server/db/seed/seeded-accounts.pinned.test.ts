import { describe, expect, it } from 'vitest';
import { seededAccountsInFix } from '@kitstak/db/seeded-accounts';
import { DEMO_EMAIL_DOMAIN, DEMO_ORG, DEMO_USERS } from './fixtures';

/**
 * F-144: deploy/data-fixes/2026-12-23-f144-seeded-accounts-list.sql switches off the demo sign ins
 * in production. Its list must be exactly what this seed creates (index.ts: one user per
 * DEMO_USERS entry, `<key>@DEMO_EMAIL_DOMAIN`, members of DEMO_ORG). Add or remove a demo user and
 * this fails until the data fix list follows.
 */
describe('the CRM demo sign ins and the F-144 data fix list', () => {
  it('are the same accounts in the same organization', () => {
    const seeded = DEMO_USERS.map((entry) => ({
      email: `${entry.key}@${DEMO_EMAIL_DOMAIN}`,
      name: entry.name,
      orgSlug: DEMO_ORG.slug,
      source: 'crm',
    }));
    const byEmail = (a: { email: string }, b: { email: string }) => a.email.localeCompare(b.email);
    expect(seededAccountsInFix('crm').sort(byEmail)).toEqual(seeded.sort(byEmail));
  });
});
