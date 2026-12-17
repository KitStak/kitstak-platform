import { withOrg } from '@/server/db/scope';
import { db } from '@/server/db';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady } from '@/test/db';
import { vendor1099, vendor1099Csv } from './report-reads';
import { env } from '@/server/env';
import { ensureLedgerSetup, writeDefaults } from './setup';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
describe.runIf(ready)('Vendor reporting policy', () => {
  it('rejects an invalid selection but isolates a malformed stored zone from the currency', async () => {
    const org = await createTestOrg('fallback-zone');
    try {
      await org.query(
        "insert into core.organization_defaults(org_id,timezone,currency) values ($1,'Invalid/Zone','CAD')",
        [org.orgId],
      );
      await expect(
        withOrg(org.orgId, async () =>
          db.transaction(async (tx) => writeDefaults(tx, org.orgId, 'Invalid/Selection')),
        ),
      ).rejects.toThrow(/Pick a time zone/);
      expect(await ensureLedgerSetup(org.orgId)).toMatchObject({
        timezone: env.LEDGER_DEFAULT_TIMEZONE,
        currency: 'CAD',
      });
    } finally {
      await org.destroy();
    }
  });
  it('preserves configured non-USD books and refuses a US-only report', async () => {
    const org = await createTestOrg('threshold-cad');
    try {
      const owner = await org.member('owner', 'Report Owner');
      await org.query(
        "insert into core.organization_defaults(org_id,timezone,currency) values ($1,'America/Toronto','CAD')",
        [org.orgId],
      );
      await ensureLedgerSetup(org.orgId);
      await org.query("update core.organization_defaults set timezone='UTC',currency='USD' where org_id=$1", [
        org.orgId,
      ]);
      expect(await ensureLedgerSetup(org.orgId)).toMatchObject({
        timezone: 'America/Toronto',
        currency: 'CAD',
      });
      await expect(vendor1099(owner, { year: '2026' })).rejects.toThrow(/USD workspace/);
    } finally {
      await org.destroy();
    }
  });
  it('applies first setup defaults and reads the selected year, while an org switch blocks both outputs', async () => {
    const org = await createTestOrg('threshold');
    const other = await createTestOrg('threshold-other');
    try {
      const owner = await org.member('owner', 'Report Owner');
      await org.query(
        "insert into core.organization_defaults(org_id,timezone,currency) values ($1,'Europe/London','USD')",
        [org.orgId],
      );
      expect(await ensureLedgerSetup(org.orgId)).toMatchObject({
        timezone: 'Europe/London',
        currency: 'USD',
      });
      const input = { year: '2026' };
      expect(await vendor1099(owner, input)).toMatchObject({
        year: 2026,
        threshold: '60000',
        confirmed: false,
      });
      expect((await vendor1099Csv(owner, input)).csv).toContain('confirmation');
      await org.query(
        "insert into core.capability_settings(org_id,capability,enabled) values ($1,'ledger.reports.vendor1099',false)",
        [org.orgId],
      );
      for (const scopedOrg of [org, other]) {
        const result = await withOrg(scopedOrg.orgId, async () =>
          db.execute<{ n: number }>(sql`
          select count(*)::int as n from core.capability_settings c join core.organization_defaults d using (org_id)
          where c.org_id=${org.orgId}::uuid`),
        );
        expect(result.rows[0]?.n).toBe(scopedOrg === org ? 1 : 0);
      }
      await expect(vendor1099(owner, input)).rejects.toThrow(/unavailable/);
      await expect(vendor1099Csv(owner, input)).rejects.toThrow(/unavailable/);
    } finally {
      await Promise.all([org.destroy(), other.destroy()]);
    }
  });
});
