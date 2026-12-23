import { describe, expect, it } from 'vitest';
import { seededAccountsInFix } from '@kitstak/db/seeded-accounts';
import { RICH_PLANS } from './rich';

/**
 * F-144: deploy/data-fixes/2026-12-23-f144-seeded-accounts-list.sql switches off the demo sign ins
 * in production. The Pulse seed makes a sign in only for a role with `login` (`ensureDemoLogin`),
 * and only when the WMS or CRM seed has not made that person already. So every such address must
 * be in the data fix list, in the organization this seed puts it in.
 */
describe('the Pulse demo sign ins and the F-144 data fix list', () => {
  it('are all in the list, in the same organization', () => {
    const listed = new Set(seededAccountsInFix().map((row) => `${row.name} ${row.email} in ${row.orgSlug}`));
    const logins = Object.entries(RICH_PLANS).flatMap(([orgSlug, plan]) =>
      plan.roles.flatMap((role) =>
        role.login ? [`${role.login.name} ${role.email.toLowerCase()} in ${orgSlug}`] : [],
      ),
    );
    expect(logins.length).toBeGreaterThan(0);
    expect(logins.filter((login) => !listed.has(login))).toEqual([]);
  });
});
