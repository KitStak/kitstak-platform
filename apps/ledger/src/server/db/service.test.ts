import { expect, it, vi } from 'vitest';
import { asSystem, dbGuardRequired, guardSetup, systemOrg, withOrg } from './scope';

it('carries workspace into service reads and rejects switching or dropping it', async () => {
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  vi.stubEnv('DATABASE_URL', 'postgres://kitstak_ledger@localhost/kitstak');
  try {
    expect(dbGuardRequired()).toBe(true);
    await Promise.all(
      [a, b].map((org) =>
        withOrg(org, async () => {
          expect(guardSetup()).toContain("set_config('core.org_id', '" + org + "', true)");
          await asSystem('sibling reads retain their workspace', async () => {
            await Promise.resolve();
            expect(systemOrg()).toBe(org);
            expect(() => withOrg(org === a ? b : a, systemOrg)).toThrow();
            expect(() => asSystem('cannot switch workspace', systemOrg, org === a ? b : a)).toThrow();
            expect(() => asSystem('cannot clear workspace', systemOrg, '')).toThrow();
          });
        }),
      ),
    );
    expect(systemOrg()).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
