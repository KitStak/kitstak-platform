/**
 * F-31, against the live database (skipped with no database):
 *
 *  - "Margin under a number" holds a job to its own target margin when the job has one, so a job
 *    never misses its target quietly because the rule's number is lower. A job with no target of
 *    its own keeps the rule's number.
 *  - Alerts follow the numbers: when a job's numbers change after the last check, the Alerts list
 *    and Home check the rules again on load, with no "Check now".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { marginLine } from './alerts';

const domain = await import('./test-exports');
const ready = await databaseReady();

describe('marginLine', () => {
  it("uses the job's own target when it has one, else the rule's number", () => {
    expect(marginLine(1500, 4000)).toEqual({ bp: 4000, from: 'job' });
    expect(marginLine(1500, null)).toEqual({ bp: 1500, from: 'rule' });
    expect(marginLine(1500, undefined)).toEqual({ bp: 1500, from: 'rule' });
  });
});

describe.skipIf(!ready)('margin alerts use the job target and follow the numbers (F-31)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let ownTarget: { id: string; number: string };
  let ruleOnly: { id: string; number: string };
  let ruleId: string;

  const marginAlerts = async () =>
    (await domain.listAlerts(owner, { status: 'open' }))
      .filter((alert) => alert.kind === 'margin_below')
      .map((alert) => ({ job: alert.entityLabel?.split(' ')[0], body: alert.body }));

  const setMargin = async (jobId: string, bp: number) =>
    org.query(
      `update pulse.job_stats set projected_margin_bp = $2, computed_at = clock_timestamp() where job_id = $1`,
      [jobId, bp],
    );

  beforeAll(async () => {
    org = await createTestOrg('pulse-alerts-fresh');
    owner = await org.member('owner', 'Alerts Owner');
    const client = await domain.createClient(owner, { name: 'Lumen Skincare' });
    const a = await domain.createJob(owner, {
      name: 'Serum kits',
      clientId: client.id,
      status: 'active',
      unitPrice: '2.0000',
    });
    const b = await domain.createJob(owner, {
      name: 'Gift boxes',
      clientId: client.id,
      status: 'active',
      unitPrice: '2.0000',
    });
    ownTarget = { id: a.id, number: a.number };
    ruleOnly = { id: b.id, number: b.number };
    await org.query(`update pulse.jobs set target_margin_bp = 4000 where id = $1`, [ownTarget.id]);
    // Only the rule under test speaks: the starter rules would raise their own alerts on these numbers.
    await org.query(`update pulse.alert_rules set enabled = false where org_id = $1`, [org.orgId]);
    ruleId = (
      await domain.createAlertRule(owner, { name: 'Margin under 15%', kind: 'margin_below', threshold: '15' })
    ).id;
    await setMargin(ownTarget.id, 2500);
    await setMargin(ruleOnly.id, 2500);
    await domain.evaluateAlerts(owner);
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('fires for a job under its own 40% target even though the rule says 15%', async () => {
    const found = await marginAlerts();
    expect(found.map((alert) => alert.job)).toEqual([ownTarget.number]);
    expect(found[0]?.body).toBe("Margin is heading for 25%. This job's own target is 40%.");
    const [stored] = await org.query<{ params: Record<string, unknown> }>(
      `select params from pulse.alerts where rule_id = $1 and entity_id = $2`,
      [ruleId, ownTarget.id],
    );
    expect(stored?.params).toMatchObject({ thresholdBp: 4000, ruleThresholdBp: 1500, lineFrom: 'job' });
  });

  it('a job with no target of its own keeps the rule line', async () => {
    await setMargin(ruleOnly.id, 1000);
    const found = await marginAlerts();
    expect(found.map((alert) => alert.job).sort()).toEqual([ownTarget.number, ruleOnly.number].sort());
    expect(found.find((alert) => alert.job === ruleOnly.number)?.body).toBe(
      'Margin is heading for 10%. Alert below 15%, target 30%.',
    );
  });

  it('clears on the next load once the numbers recover, with no Check now', async () => {
    await setMargin(ownTarget.id, 4500);
    await setMargin(ruleOnly.id, 3000);
    expect(await marginAlerts()).toEqual([]);
    // Home reads the same fresh count.
    await setMargin(ruleOnly.id, 500);
    const summary = await domain.getSummary(owner, { from: '2026-11-01', to: '2026-11-30' });
    expect(summary.openAlerts).toBe(1);
  });

  it('does not check again when nothing changed since the last check', async () => {
    expect(await domain.refreshAlertsIfStale(owner)).toBe(false);
    await setMargin(ownTarget.id, 4600);
    expect(await domain.refreshAlertsIfStale(owner)).toBe(true);
    expect(await domain.refreshAlertsIfStale(owner)).toBe(false);
  });
});
