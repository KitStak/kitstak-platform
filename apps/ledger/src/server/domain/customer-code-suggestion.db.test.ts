/**
 * The code suggested for a new Ledger customer (fix list F-29): made from the name and free among
 * the workspace's customers in `core.customers`, archived ones included (ADR-009). A person without
 * the right to add customers gets no suggestion.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { suggestNewCustomerCode } from '@/server/domain/customer-code-suggestion';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('new customer code suggestion', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    org = await createTestOrg('ledger-code-suggestion');
    owner = await org.member('owner', 'Suggest Owner');
    viewer = await org.member('viewer', 'Suggest Viewer');
    await ensureLedgerSetup(org.orgId);
    await org.query(
      `insert into core.customers (org_id, code, name, deleted_at) values
         ($1, 'BEACON', 'Beacon Pharma', null),
         ($1, 'beacon2', 'Beacon Labs', null),
         ($1, 'BEACON3', 'Beacon Old Co', now())`,
      [org.orgId],
    );
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('skips live codes in any case and the code of a deleted customer', async () => {
    expect(await suggestNewCustomerCode(owner, 'Beacon Health')).toEqual({ code: 'BEACON4' });
  });

  it('gives the plain code when it is free, and nothing for an empty name', async () => {
    expect(await suggestNewCustomerCode(owner, 'Meridian Foods')).toEqual({ code: 'MERIDI' });
    expect(await suggestNewCustomerCode(owner, '  ')).toEqual({ code: '' });
  });

  it('needs the right to add customers', async () => {
    await expect(suggestNewCustomerCode(viewer, 'Meridian Foods')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
