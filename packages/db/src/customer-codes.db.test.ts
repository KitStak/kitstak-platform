/**
 * Customer code suggestions against the live database (fix list F-29): a suggested code is free in
 * `core.customers` for the org, archived customers included (ADR-009), compared without case, and
 * another org's codes do not count.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerCodeHolder, suggestCustomerCode } from './customer-codes';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.organization', 'core.customers']);

describe.skipIf(!ready)('suggestCustomerCode (database)', () => {
  let org: TestOrg;
  let other: TestOrg;

  const addCustomer = async (
    target: TestOrg,
    code: string,
    name: string,
    archived = false,
  ): Promise<string> => {
    const [row] = await target.query<{ id: string }>(
      `insert into core.customers (org_id, code, name, deleted_at) values ($1, $2, $3, ${archived ? 'now()' : 'null'}) returning id::text as id`,
      [target.orgId, code, name],
    );
    return row!.id;
  };

  beforeAll(async () => {
    org = await createTestOrg('customer-codes');
    other = await createTestOrg('customer-codes-other');
    await addCustomer(org, 'HARBOR', 'Harbor Roast Collective');
    await addCustomer(org, 'harbor2', 'Harbor Freight Partners');
    await addCustomer(org, 'HARBOR3', 'Harbor Lights', true);
    await addCustomer(other, 'BRIGHT', 'Bright Glow Skincare');
  });

  it('reserves normalized codes including archived rows but permits independent organizations', async () => {
    await expect(addCustomer(org, ' harbor3 ', 'Duplicate')).rejects.toMatchObject({ code: '23505' });
    await expect(addCustomer(other, 'HARBOR3', 'Other org')).resolves.toBeTruthy();
  });

  it('rejects foreign and competing CRM links at the database boundary', async () => {
    const id = await addCustomer(org, 'SUPPLY1', 'Supplier one');
    const second = await addCustomer(org, 'SUPPLY2', 'Supplier two');
    const item = crypto.randomUUID();
    const link = (target: TestOrg, customer: string) =>
      target.query(
        'insert into crm.customer_links(org_id,board_id,item_id,core_customer_id) values ($1,$2,$3,$4)',
        [target.orgId, crypto.randomUUID(), item, customer],
      );
    await expect(link(other, id)).rejects.toMatchObject({ code: '23503' });
    await link(org, id);
    await expect(link(org, second)).rejects.toMatchObject({ code: '23505' });
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('skips live codes in any case and the code of an archived customer', async () => {
    const suggestion = await suggestCustomerCode(org.db, org.orgId, 'Harbor Supply');
    expect(suggestion).toEqual({ base: 'HARBOR', code: 'HARBOR4' });
  });

  it('skips the app codes it is given as well', async () => {
    const suggestion = await suggestCustomerCode(org.db, org.orgId, 'Harbor Supply', {
      alsoTaken: ['harbor4'],
    });
    expect(suggestion.code).toBe('HARBOR5');
  });

  it('takes an app base and separator (Pulse writes HARBOR-2)', async () => {
    await addCustomer(org, 'HARBOR-ROAST', 'Harbor Roast Old', true);
    const suggestion = await suggestCustomerCode(org.db, org.orgId, 'Harbor Roast', {
      base: 'HARBOR-ROAST',
      separator: '-',
      alsoTaken: ['HARBOR-ROAST-2'],
    });
    expect(suggestion).toEqual({ base: 'HARBOR-ROAST', code: 'HARBOR-ROAST-3' });
  });

  it('does not count codes of another org', async () => {
    const suggestion = await suggestCustomerCode(org.db, org.orgId, 'Bright Glow Skincare');
    expect(suggestion.code).toBe('BRIGHT');
  });

  it('names the holder of a code, live before archived, and lets a customer keep its own', async () => {
    expect(await customerCodeHolder(org.db, org.orgId, 'Harbor2')).toMatchObject({
      code: 'harbor2',
      name: 'Harbor Freight Partners',
      archived: false,
    });
    expect(await customerCodeHolder(org.db, org.orgId, 'HARBOR3')).toMatchObject({ archived: true });
    expect(await customerCodeHolder(org.db, org.orgId, 'BRIGHT')).toBeNull();
    const own = await customerCodeHolder(org.db, org.orgId, 'HARBOR');
    expect(await customerCodeHolder(org.db, org.orgId, 'HARBOR', own!.id)).toBeNull();
  });
});
