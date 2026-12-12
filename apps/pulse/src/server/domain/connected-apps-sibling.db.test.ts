/**
 * The Connected apps page names each sibling app's state by the sibling rule (CR-4, F-127): a
 * full app is connected, a view only app shows as view only (it is shown, but nothing syncs or
 * links), and an app the plan does not have is not on the plan. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { integrationAvailability } from '@/server/integrations/detect';
import type { DomainContext } from './_shared';
import { getConnectedApps } from './sync';

const ready = await databaseReady();

describe.skipIf(!ready)('F-127: Connected apps shows a view only app as view only', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('pulse-connected-sibling');
    owner = await org.member('owner', 'Connected Owner');
    // Pulse and Projects active, the CRM a trial that ended (view only), the WMS never bought.
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null), ($1, 'projects', 'active', 'manual', null),
              ($1, 'crm', 'trialing', 'trial', now() - interval '2 days')`,
      [org.orgId],
    );
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('keeps the view only CRM out of syncs and links, but shows it', async () => {
    const write = await integrationAvailability(owner);
    expect(write.crm).toBe(false);
    const read = await integrationAvailability(owner, 'read');
    expect(read.crm).toBe(true);
    expect(read.readOnly.crm).toBe(true);
  });

  it('names each app by its state', async () => {
    const connected = await getConnectedApps(owner);
    expect(connected.apps.map((app) => [app.app, app.state])).toEqual([
      ['crm', 'view_only'],
      ['wms', 'not_on_plan'],
      ['projects', 'connected'],
    ]);
  });
});
