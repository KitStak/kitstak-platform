/**
 * DYN-14 against the local database: the Money home headline reads what the workspace owes only for a
 * person who may read bills. Every built in role with Money home may; a custom role can leave it out.
 * Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectLedgerAccess, NO_ACCESS, type LedgerAccess } from '@kitstak/ledger-bridge';
import { LEDGER_PERMISSION } from '@kitstak/ledger-bridge/rights';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

let custom: LedgerAccess | null = null;
vi.mock('./access', async (original) => {
  const real = await original<typeof import('./access')>();
  return { ...real, ledgerAccessFor: async (ctx: DomainContext) => custom ?? real.ledgerAccessFor(ctx) };
});
const { moneyHeadline } = await import('./home');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Money home headline by right (DYN-14)', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('ledger-home');
    owner = await org.member('owner', 'Home Owner');
  });
  afterAll(async () => {
    custom = null;
    await org?.destroy();
  });

  it('reads both sides for an owner', async () => {
    custom = null;
    await expect(moneyHeadline(owner)).resolves.toMatchObject({ owedToYouCents: '0', youOweCents: '0' });
  });

  it('sends no "you owe" number to a role with money but no bills', async () => {
    custom = projectLedgerAccess(NO_ACCESS, [
      { app: 'ledger', role: 'custom:x', permissions: [LEDGER_PERMISSION['money:read']] },
    ]);
    expect(custom.rights).toContain('money:read');
    await expect(moneyHeadline(owner)).resolves.toMatchObject({ owedToYouCents: '0', youOweCents: null });
  });
});
