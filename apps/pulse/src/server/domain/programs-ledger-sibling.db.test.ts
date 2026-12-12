/**
 * The Programs tracker and the Ledger card follow the sibling rule at the read level (CR-4, F-127,
 * OR-100): a view only Projects still shows the Programs page and menu, read only (no Track in
 * Pulse, no Sync now), and a view only Ledger still shows its card as view only. The program sync,
 * the Ledger sync and the switch for Pulse's own repeating costs keep the write use, so a view only
 * app writes nothing and Pulse makes its repeating costs again. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { programsReady } from '@/server/integrations/programs';
import type { DomainContext } from './_shared';
import { ledgerMakesRepeats } from './overhead';
import { getProgramsAvailability, listTrackedPrograms } from './programs';
import { getLedgerConnection, ledgerReady } from './sync-ledger';

const ready = await databaseReady();

async function orgWith(name: string, projects: string, ledger: string) {
  const org = await createTestOrg(name);
  const owner = await org.member('owner', 'Programs Owner');
  // `active` is full access; a trial that ended two days ago is view only.
  const row = (status: string) =>
    status === 'active' ? `'active', 'manual', null` : `'trialing', 'trial', now() - interval '2 days'`;
  await org.query(
    `insert into core.entitlements (org_id, module, status, source, current_period_end)
     values ($1, 'pulse', 'active', 'manual', null), ($1, 'projects', ${row(projects)}),
            ($1, 'ledger', ${row(ledger)})`,
    [org.orgId],
  );
  return { org, owner };
}

describe.skipIf(!ready)('OR-100: Programs and the Ledger card read a view only sibling', () => {
  let viewOnly: TestOrg;
  let full: TestOrg;
  let viewOnlyOwner: DomainContext;
  let fullOwner: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    ({ org: viewOnly, owner: viewOnlyOwner } = await orgWith(
      'pulse-or100-view-only',
      'view_only',
      'view_only',
    ));
    ({ org: full, owner: fullOwner } = await orgWith('pulse-or100-full', 'active', 'active'));
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await viewOnly?.destroy();
    await full?.destroy();
  });

  it('shows the Programs page read only while Projects is view only', async () => {
    expect(await programsReady(viewOnlyOwner)).toBe(false);
    expect(await programsReady(viewOnlyOwner, 'read')).toBe(true);
    expect(await getProgramsAvailability(viewOnlyOwner)).toEqual({
      available: true,
      readOnly: true,
      reason: null,
    });
    const list = await listTrackedPrograms(viewOnlyOwner, {});
    expect(list.available).toBe(true);
    expect(list.canTrack).toBe(false);
  });

  it('shows the Ledger card as view only, with the sync and the repeating cost switch off', async () => {
    expect(await ledgerReady(viewOnlyOwner)).toBe(false);
    expect(await ledgerReady(viewOnlyOwner, 'read')).toBe(true);
    expect((await getLedgerConnection(viewOnlyOwner)).state).toBe('view_only');
    expect(await ledgerMakesRepeats(viewOnlyOwner)).toBe(false);
  });

  it('keeps full access as before', async () => {
    expect(await getProgramsAvailability(fullOwner)).toEqual({
      available: true,
      readOnly: false,
      reason: null,
    });
    expect((await listTrackedPrograms(fullOwner, {})).canTrack).toBe(true);
    expect((await getLedgerConnection(fullOwner)).state).toBe('connected');
    expect(await ledgerMakesRepeats(fullOwner)).toBe(true);
  });
});
