/**
 * F-170: the Program files (statement, trends and share report) write a name or a label that a
 * spreadsheet would run as a formula as text, and keep a credit as a negative number.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = await databaseReady(['pm.projects', 'pm.builds', 'pm.build_output', 'pm.program_ledger']);
const KEY = 'CSV';

describe.skipIf(!ready)('Program files as CSV (F-170)', { timeout: 30_000 }, () => {
  let programs: typeof import('./index');
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    programs = await import('./index');
    const { fixturePayload } = await import('./fixture');
    org = await createTestOrg('program-csv');
    owner = await org.member('owner');
    const payload = fixturePayload({
      key: KEY,
      name: '=1+1',
      ownerId: owner.userId,
      startDate: '2026-09-01',
      withSchedule: false,
    });
    await programs.createProgram(owner, {
      ...payload,
      variants: {
        ...payload.variants,
        rows: payload.variants.rows.map((row, i) => (i === 0 ? { ...row, name: '@SUM(A1)' } : row)),
      },
      priceCard: {
        ...payload.priceCard,
        oneTime: [{ label: '+SUM(A1)', amountCents: '25000', chargeOn: '2026-09-01' }],
      },
    });
    await programs.addOneTimeCharge(owner, KEY, {
      kind: 'adjustment',
      label: 'Credit',
      reason: 'Short delivery',
      amountCents: '-1250',
      chargeOn: '2026-09-01',
    });
    const variant = (await programs.listVariants(owner, KEY)).find((row) => row.name === '@SUM(A1)');
    await programs.createBuild(owner, KEY, {
      buildDate: '2026-09-02',
      plannedQty: '10',
      variantId: variant?.id,
    });
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('statement', async () => {
    const { body } = await programs.statementCsv(owner, KEY, '2026-09');
    const lines = body.split('\n');
    expect(lines.find((line) => line.includes('SUM(A1)'))).toMatch(/,'\+SUM\(A1\),/);
    expect(lines.find((line) => line.includes('Credit'))).toMatch(/,-12\.50$/);
  });

  it('trends', async () => {
    const { body } = await programs.trendsCsv(owner, { from: '2026-09', to: '2026-09', groupBy: 'program' });
    expect(body.split('\n')[1]).toMatch(/^'=1\+1,kits,/);
  });

  it('share report', async () => {
    const file = await programs.shareReport(owner, {
      key: KEY,
      week: '2026-08-31',
      format: 'csv',
      includeCharges: false,
    });
    expect(String(file.body)).toContain("\n'@SUM(A1),10");
  });
});
