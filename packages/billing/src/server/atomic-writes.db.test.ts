/**
 * DB-05: a billing change and the rows that belong to it (cancel feedback, audit line, queued email)
 * are written in one transaction, or not at all. Proven against the local dev Postgres.
 *
 * Two test tools:
 *  - `failing` wraps the database so one chosen write throws, on the handle and inside transactions.
 *  - `quietGateway` answers like the gateway but sends no event, the way Stripe answers before its
 *    webhook arrives. The test gateway delivers its event at once, and that event stores the plan
 *    row by itself, which would hide a rollback.
 */
import { billingAccounts, billingAuditLog, billingEmails } from '@kitstak/db/schema';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanSelection } from '../catalog';
import { completeTestCheckout, testRunDue } from '../gateway/test';
import type { BillingGateway, GatewaySubscription } from '../gateway/types';
import { createTestOrg, openTestDb, removeTestOrg, testRuntime, type TestOrg } from '../testing/db';
import { addBillingManager, removeBillingManager } from './access';
import { pausePlan, scheduleCancel, undoCancel, undoPause } from './cancel';
import { createCheckout } from './checkout';
import type { BillingDb, BillingRuntime } from './db';

const { pool, db, available } = await openTestDb();
if (!available && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1')) {
  throw new Error('DB-05 requires a migrated billing database');
}
vi.setConfig({ testTimeout: 90_000 });

const DAY = 24 * 60 * 60 * 1000;
const CARD = {
  cardNumber: '4242 4242 4242 4242',
  expMonth: 12,
  expYear: 2031,
  cvc: '123',
  name: 'Maya Chen',
  postalCode: '60601',
};
const FAILS_AT_RENEWAL = '4000 0000 0000 0341';
const CRM: PlanSelection = { products: ['crm'], seats: 2, warehouses: 1, people: 1, interval: 'monthly' };

type Write = { kind: 'insert' | 'update'; table: unknown; values: Record<string, unknown> };

/** The same database, but the write `fails` picks throws. Transactions get the same wrapper. */
function failing(real: BillingDb, fails: (write: Write) => boolean): BillingDb {
  const wrap = (target: object): object =>
    new Proxy(target, {
      get(inner, prop) {
        const value = Reflect.get(inner, prop, inner) as unknown;
        if (typeof value !== 'function') return value;
        const call = (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(inner, args);
        if (prop === 'transaction') {
          return (run: (tx: object) => Promise<unknown>, ...rest: unknown[]) =>
            call((tx: object) => run(wrap(tx)), ...rest);
        }
        if (prop === 'insert' || prop === 'update') {
          const step = prop === 'insert' ? 'values' : 'set';
          return (table: unknown) => {
            const builder = call(table) as Record<string, (values: Record<string, unknown>) => unknown>;
            return new Proxy(builder, {
              get(b, p) {
                const member = Reflect.get(b, p, b) as unknown;
                if (p !== step || typeof member !== 'function') {
                  return typeof member === 'function' ? member.bind(b) : member;
                }
                return (values: Record<string, unknown>) => {
                  if (fails({ kind: prop, table, values })) throw new Error('forced write failure');
                  return b[step]!(values);
                };
              },
            });
          };
        }
        return call;
      },
    });
  return wrap(real as unknown as object) as unknown as BillingDb;
}

const failAudit = (action: string) => (write: Write) =>
  write.kind === 'insert' && write.table === billingAuditLog && write.values.action === action;
const failEmail = (template: string) => (write: Write) =>
  write.kind === 'insert' && write.table === billingEmails && write.values.template === template;

/** Answers with the changed subscription and tells nobody: no stored change, no event. */
function quietGateway(
  rt: BillingRuntime,
  change: (current: GatewaySubscription, at: Date | undefined) => GatewaySubscription,
): BillingGateway {
  const real = rt.gateway!;
  const answer = async (id: string, at?: Date) => {
    const current = await real.getSubscription(id);
    if (!current) throw new Error('no subscription');
    return change(current, at);
  };
  return {
    ...real,
    setCancelAtPeriodEnd: (id) => answer(id),
    pause: (id, resumesAt) => answer(id, resumesAt),
    resume: (id) => answer(id),
    cancelNow: async (id) => ({ subscription: await answer(id), voidedCents: 9800 }),
  };
}

const orgs: TestOrg[] = [];

async function paidPlan(card = CARD.cardNumber, start = '2026-10-16T00:00:00.000Z') {
  const org = await createTestOrg(pool, ['member']);
  orgs.push(org);
  const clock = { at: new Date(start) };
  const rt = testRuntime(db, { now: () => clock.at });
  const actor = { userId: org.owner.id, label: org.owner.name };
  const checkout = await createCheckout(rt, {
    orgId: org.orgId,
    orgName: org.name,
    selection: CRM,
    actor,
    actorEmail: org.owner.email,
  });
  if (!checkout.ok) throw new Error(checkout.error.message);
  const paid = await completeTestCheckout(rt, {
    sessionId: checkout.data.sessionId,
    ...CARD,
    cardNumber: card,
  });
  if (!paid.ok) throw new Error(paid.error.message);
  return { org, orgId: org.orgId, rt, actor, clock };
}

const count = async (text: string, values: unknown[]): Promise<number> =>
  Number((await pool.query<{ n: string }>(`select count(*) as n from ${text}`, values)).rows[0]!.n);
const feedback = (orgId: string) => count(`core.billing_cancel_feedback where org_id = $1`, [orgId]);
const audits = (orgId: string, action: string) =>
  count(`core.billing_audit_log where org_id = $1 and action = $2`, [orgId, action]);
const mails = (orgId: string, template: string) =>
  count(`core.billing_emails where org_id = $1 and template = $2`, [orgId, template]);
const managers = (orgId: string) => count(`core.billing_managers where org_id = $1`, [orgId]);
const plan = async (orgId: string) =>
  (
    await pool.query<{
      status: string;
      cancel_at_period_end: boolean;
      pause_resumes_at: Date | null;
      ended_reason: string | null;
    }>(
      `select status, cancel_at_period_end, pause_resumes_at, ended_reason from core.billing_subscriptions where org_id = $1`,
      [orgId],
    )
  ).rows[0]!;

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  for (const org of orgs) await removeTestOrg(pool, org);
  await pool.end();
});

describe.skipIf(!available)('DB-05 cancel and pause write the plan and its rows together', () => {
  it('scheduleCancel: plan row, feedback, audit line and email all exist on success', async () => {
    const s = await paidPlan();
    const done = await scheduleCancel(s.rt, {
      orgId: s.orgId,
      reason: 'seasonal',
      detail: null,
      actor: s.actor,
    });
    expect(done.ok).toBe(true);
    expect((await plan(s.orgId)).cancel_at_period_end).toBe(true);
    expect(await feedback(s.orgId)).toBe(1);
    expect(await audits(s.orgId, 'cancel.scheduled')).toBe(1);
    expect(await mails(s.orgId, 'cancel_scheduled')).toBeGreaterThan(0);
  });

  it.each([
    ['the audit line', failAudit('cancel.scheduled')],
    ['the email', failEmail('cancel_scheduled')],
  ])(
    'scheduleCancel: when %s cannot be written nothing is stored, and a retry stores it all',
    async (_, fails) => {
      const s = await paidPlan();
      const gateway = quietGateway(s.rt, (sub) => ({
        ...sub,
        cancelAtPeriodEnd: true,
        cancelAt: sub.currentPeriodEnd,
      }));
      const input = { orgId: s.orgId, reason: 'seasonal' as const, detail: 'Back in spring', actor: s.actor };

      const failed = await scheduleCancel({ ...s.rt, gateway, db: failing(db, fails) }, input);
      expect(failed).toMatchObject({ ok: false, error: { code: 'gateway_error' } });
      expect((await plan(s.orgId)).cancel_at_period_end).toBe(false);
      expect(await feedback(s.orgId)).toBe(0);
      expect(await audits(s.orgId, 'cancel.scheduled')).toBe(0);
      expect(await mails(s.orgId, 'cancel_scheduled')).toBe(0);

      const retried = await scheduleCancel({ ...s.rt, gateway }, input);
      expect(retried.ok).toBe(true);
      expect((await plan(s.orgId)).cancel_at_period_end).toBe(true);
      expect(await feedback(s.orgId)).toBe(1);
      expect(await audits(s.orgId, 'cancel.scheduled')).toBe(1);
      expect(await mails(s.orgId, 'cancel_scheduled')).toBeGreaterThan(0);
    },
  );

  it('undoCancel: when the audit line cannot be written the cancel stays, and a retry is recorded', async () => {
    const s = await paidPlan();
    await scheduleCancel(s.rt, { orgId: s.orgId, reason: null, detail: null, actor: s.actor });
    const gateway = quietGateway(s.rt, (sub) => ({ ...sub, cancelAtPeriodEnd: false, cancelAt: null }));
    const input = { orgId: s.orgId, actor: s.actor };

    const failed = await undoCancel({ ...s.rt, gateway, db: failing(db, failAudit('cancel.undone')) }, input);
    expect(failed).toMatchObject({ ok: false, error: { code: 'gateway_error' } });
    expect((await plan(s.orgId)).cancel_at_period_end).toBe(true);
    expect(await feedback(s.orgId)).toBe(1); // only the cancel itself, no "kept" row

    expect((await undoCancel({ ...s.rt, gateway }, input)).ok).toBe(true);
    expect((await plan(s.orgId)).cancel_at_period_end).toBe(false);
    expect(await feedback(s.orgId)).toBe(2);
    expect(await audits(s.orgId, 'cancel.undone')).toBe(1);
  });

  it('pausePlan: plan row, feedback, audit line and email all exist on success', async () => {
    const s = await paidPlan();
    const done = await pausePlan(s.rt, { orgId: s.orgId, months: 2, reason: 'seasonal', actor: s.actor });
    expect(done.ok).toBe(true);
    expect((await plan(s.orgId)).pause_resumes_at).not.toBeNull();
    expect(await feedback(s.orgId)).toBe(1);
    expect(await audits(s.orgId, 'pause.scheduled')).toBe(1);
    expect(await mails(s.orgId, 'paused')).toBeGreaterThan(0);
  });

  it.each([
    ['the audit line', failAudit('pause.scheduled')],
    ['the email', failEmail('paused')],
  ])(
    'pausePlan: when %s cannot be written nothing is stored, and a retry stores it all',
    async (_, fails) => {
      const s = await paidPlan();
      const gateway = quietGateway(s.rt, (sub, resumesAt) => ({ ...sub, pauseResumesAt: resumesAt ?? null }));
      const input = { orgId: s.orgId, months: 1 as const, reason: 'seasonal' as const, actor: s.actor };

      const failed = await pausePlan({ ...s.rt, gateway, db: failing(db, fails) }, input);
      expect(failed).toMatchObject({ ok: false, error: { code: 'gateway_error' } });
      expect((await plan(s.orgId)).pause_resumes_at).toBeNull();
      expect(await feedback(s.orgId)).toBe(0);
      expect(await audits(s.orgId, 'pause.scheduled')).toBe(0);
      expect(await mails(s.orgId, 'paused')).toBe(0);

      const retried = await pausePlan({ ...s.rt, gateway }, input);
      expect(retried.ok).toBe(true);
      expect((await plan(s.orgId)).pause_resumes_at).not.toBeNull();
      expect(await feedback(s.orgId)).toBe(1);
      expect(await audits(s.orgId, 'pause.scheduled')).toBe(1);
      expect(await mails(s.orgId, 'paused')).toBeGreaterThan(0);
    },
  );

  it('undoPause: when the audit line cannot be written the pause stays, and a retry is recorded', async () => {
    const s = await paidPlan();
    await pausePlan(s.rt, { orgId: s.orgId, months: 1, reason: null, actor: s.actor });
    const gateway = quietGateway(s.rt, (sub) => ({ ...sub, pauseResumesAt: null }));
    const input = { orgId: s.orgId, actor: s.actor };

    const failed = await undoPause({ ...s.rt, gateway, db: failing(db, failAudit('pause.undone')) }, input);
    expect(failed).toMatchObject({ ok: false, error: { code: 'gateway_error' } });
    expect((await plan(s.orgId)).pause_resumes_at).not.toBeNull();

    expect((await undoPause({ ...s.rt, gateway }, input)).ok).toBe(true);
    expect((await plan(s.orgId)).pause_resumes_at).toBeNull();
    expect(await audits(s.orgId, 'pause.undone')).toBe(1);
  });

  it('cancel with a bill open: when the audit line cannot be written no feedback is left behind', async () => {
    const s = await paidPlan(FAILS_AT_RENEWAL);
    s.clock.at = new Date(s.clock.at.getTime() + 31 * DAY);
    await testRunDue(s.rt, { orgId: s.orgId });
    expect((await plan(s.orgId)).status).toBe('past_due');
    const gateway = quietGateway(s.rt, (sub) => ({
      ...sub,
      status: 'canceled',
      canceledAt: s.clock.at,
      endedAt: s.clock.at,
    }));

    const failed = await scheduleCancel(
      { ...s.rt, gateway, db: failing(db, failAudit('cancel.ended_now')) },
      { orgId: s.orgId, reason: 'too_expensive', detail: null, actor: s.actor },
    );
    // The gateway (the real one, which the quiet one reads) still has the plan running.
    expect(failed).toMatchObject({ ok: false, error: { code: 'gateway_error' } });
    expect(await plan(s.orgId)).toMatchObject({ status: 'past_due', ended_reason: null });
    expect(await feedback(s.orgId)).toBe(0);
    expect(await audits(s.orgId, 'cancel.ended_now')).toBe(0);
    expect(await audits(s.orgId, 'plan.ended')).toBe(0);
  });
});

describe.skipIf(!available)('DB-05 checkout stores the customer and the gateway together', () => {
  it('leaves no customer row when the account row cannot be updated', async () => {
    const org = await createTestOrg(pool);
    orgs.push(org);
    const rt = testRuntime(
      failing(
        db,
        (write) => write.kind === 'update' && write.table === billingAccounts && 'gateway' in write.values,
      ),
    );
    const opened = await createCheckout(rt, {
      orgId: org.orgId,
      orgName: org.name,
      selection: CRM,
      actor: { userId: org.owner.id, label: org.owner.name },
      actorEmail: org.owner.email,
    });
    expect(opened).toMatchObject({ ok: false, error: { code: 'gateway_error' } });
    expect(await count(`core.stripe_customers where org_id = $1`, [org.orgId])).toBe(0);
  });
});

describe.skipIf(!available)('DB-05 billing managers without Core roles', () => {
  it('adds and removes a manager with its audit line, or not at all', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    const org = await createTestOrg(pool, ['member']);
    orgs.push(org);
    const { orgId } = org;
    const input = {
      orgId,
      userId: org.people[1]!.id,
      actor: { userId: org.owner.id, label: org.owner.name },
    };
    const rt = testRuntime(db);

    await expect(
      addBillingManager({ ...rt, db: failing(db, failAudit('manager.added')) }, input),
    ).rejects.toThrow('forced write failure');
    expect(await managers(orgId)).toBe(0);

    expect((await addBillingManager(rt, input)).ok).toBe(true);
    expect(await managers(orgId)).toBe(1);
    expect(await audits(orgId, 'manager.added')).toBe(1);

    await expect(
      removeBillingManager({ ...rt, db: failing(db, failAudit('manager.removed')) }, input),
    ).rejects.toThrow('forced write failure');
    expect(await managers(orgId)).toBe(1);
    expect(await audits(orgId, 'manager.removed')).toBe(0);

    expect((await removeBillingManager(rt, input)).ok).toBe(true);
    expect(await managers(orgId)).toBe(0);
    expect(await audits(orgId, 'manager.removed')).toBe(1);
  });
});
