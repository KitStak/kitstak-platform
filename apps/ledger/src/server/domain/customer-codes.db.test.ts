/**
 * Customer codes in the shared registry (architecture finding AF-02): an archived `core.customers` row
 * keeps its code, because other apps still point at it. WMS archives the customer of a deleted client,
 * and Ledger archives its own. A new Ledger customer with that code is refused with a field message,
 * not a server error from the unique constraint.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCustomer } from '@/server/domain/customers';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError, type DomainError } from '@/server/errors';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

async function refusal(promise: Promise<unknown>): Promise<DomainError | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return error;
    throw error;
  }
}

const profile = {
  phone: null,
  billingContactName: null,
  billingAddress: null,
  termsId: null,
  defaultTaxRateId: null,
  taxExempt: false,
  exemptionNote: null,
  remindersEnabled: true,
  notes: null,
  billingEmails: [],
};

describe.skipIf(!ready)('customer codes held by archived customers', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    org = await createTestOrg('ledger-codes');
    owner = await org.member('owner', 'Codes Owner');
    await ensureLedgerSetup(org.orgId);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('refuses a new customer whose code an archived customer holds, and keeps the archived one', async () => {
    const [archived] = await org.query<{ id: string }>(
      `insert into core.customers (org_id, code, name, deleted_at) values ($1, 'GONE1', 'Deleted Client Co', now())
       returning id`,
      [org.orgId],
    );
    const error = await refusal(createCustomer(owner, { ...profile, code: 'GONE1', name: 'New Co' }));
    expect(error?.code).toBe('CONFLICT');
    expect(error?.message).toBe(
      'The code GONE1 belonged to Deleted Client Co, which was deleted. Use another code.',
    );
    expect(error?.fields).toEqual({ code: 'Already used.' });
    const rows = await org.query<{ id: string; name: string }>(
      'select id, name from core.customers where org_id = $1 and code = $2',
      [org.orgId, 'GONE1'],
    );
    expect(rows).toEqual([{ id: archived!.id, name: 'Deleted Client Co' }]);
  });

  it('compares the archived code without case, as WMS does', async () => {
    await org.query(
      `insert into core.customers (org_id, code, name, deleted_at) values ($1, 'CASE1', 'Case Co', now())`,
      [org.orgId],
    );
    const error = await refusal(createCustomer(owner, { ...profile, code: 'case1', name: 'Lower Co' }));
    expect(error?.code).toBe('CONFLICT');
    expect(error?.fields).toEqual({ code: 'Already used.' });
  });

  it('still takes a code no customer holds', async () => {
    const id = await createCustomer(owner, { ...profile, code: 'FRESH1', name: 'Fresh Co' });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
