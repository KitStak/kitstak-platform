import { expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady } from '@/test/db';
import { connectedApps } from './connected-apps';
import { ensureLedgerSetup } from './setup';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

it.skipIf(!ready)(
  'dates Pulse and Projects from Ledger activity even with newer dormant inbox notes',
  async () => {
    const org = await createTestOrg('connected dates');
    try {
      const owner = await org.member('owner', 'Connected apps owner');
      await ensureLedgerSetup(org.orgId);
      const params = [org.orgId];
      await org.query("update ledger.settings set timezone='America/Chicago' where org_id=$1", params);
      await org.query(
        `insert into ledger.bridge_events(org_id,kind,target_id,processed_at)
       values ($1,'pulse_month_changed','month','2026-12-16 12:00Z'),
              ($1,'pm_program_changed','program','2026-12-17 12:00Z')`,
        params,
      );
      const dates = async () =>
        Object.fromEntries((await connectedApps(owner)).map((app) => [app.key, app.lastOn]));
      expect(await dates()).toMatchObject({ pulse: null, projects: null });
      await org.query(
        `insert into ledger.accruals(org_id,period_month,total_cents,source,created_at)
       values ($1,'2026-10-01',100,'pulse','2026-11-01 01:30Z'),
              ($1,'2026-11-01',100,'manual','2026-12-01 01:30Z')`,
        params,
      );
      await org.query(
        `insert into ledger.activity(org_id,entity_type,verb,created_at)
       values ($1,'invoice','collections.task_made','2026-11-08 01:00Z'),
              ($1,'invoice','invoice.created','2026-12-08 01:00Z')`,
        params,
      );
      expect(await dates()).toMatchObject({ pulse: '2026-10-31', projects: '2026-11-07' });
    } finally {
      await org.destroy();
    }
  },
);
