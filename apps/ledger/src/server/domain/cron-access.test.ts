/**
 * CFG-10, N-8 (CONFIGURATION_MATRIX.md 4.3): the Ledger tick makes drafts, sends mail and pushes to
 * QuickBooks, so every step runs only for workspaces where Ledger is at full access (LC-2). View only
 * and locked workspaces are skipped (a failed read answers locked), and a workspace whose step fails
 * never stops the others.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = {
  full: '0a000000-0000-4000-8000-000000000001',
  view: '0a000000-0000-4000-8000-000000000002',
  locked: '0a000000-0000-4000-8000-000000000003',
  other: '0a000000-0000-4000-8000-000000000004',
};

const state = vi.hoisted(() => ({
  access: {} as Record<string, string>,
  ran: {} as Record<string, string[]>,
  failFor: '',
  rolesRemovedFor: [] as unknown[],
}));
const step = vi.hoisted(() => (name: string, result: unknown) => async (ctx: { orgId: string }) => {
  if (state.failFor === ctx.orgId) throw new Error('step broke');
  (state.ran[name] ??= []).push(ctx.orgId);
  return result;
});

vi.mock('@/server/db', () => ({
  db: {
    execute: async (query: SQL) => {
      const { sql, params } = new PgDialect().sqlToQuery(query);
      if (sql.includes('ledger.settings'))
        return { rows: Object.keys(state.access).map((id) => ({ id, slug: 'org', timezone: 'UTC' })) };
      if (sql.includes('sync_connections'))
        return { rows: Object.keys(state.access).map((org_id) => ({ org_id })) };
      state.rolesRemovedFor.push(...params);
      return { rows: [], rowCount: 0 };
    },
  },
}));
vi.mock('@/server/db/scope', () => ({ asSystem: (_reason: string, run: () => unknown) => run() }));
vi.mock('@kitstak/db/tenant-settings', () => ({ scheduledScopes: async () => [undefined] }));
vi.mock('@kitstak/db/feed-pulls', () => ({ runFeedPull: async () => false }));
vi.mock('@kitstak/notifications', () => ({ purgeReadNotifications: async () => 0 }));
vi.mock('@/server/entitlements', () => ({
  orgLedgerAccess: async (org: { id: string }) => state.access[org.id],
}));
vi.mock('./recurring', () => ({
  makeDueRecurringDrafts: step('makeDueRecurringDrafts', { made: 1, closedMonth: 0, failed: 0 }),
}));
vi.mock('./recurring-bills', () => ({
  makeDueRecurringBills: step('makeDueRecurringBills', { made: 1, closedMonth: 0, failed: 0 }),
}));
vi.mock('./program-invoices', () => ({
  draftDueProgramInvoices: step('draftDueProgramInvoices', { made: 0, failed: 0 }),
}));
vi.mock('./wms-bills', () => ({ takeInWmsBills: step('takeInWmsBills', { drafted: 1, failed: 0 }) }));
vi.mock('./invoice-email', () => ({
  deliverQueuedInvoiceEmails: step('deliverQueuedInvoiceEmails', { tried: 1, failures: 0 }),
}));
vi.mock('./estimate-mail', () => ({ deliverQueuedEstimateEmails: step('deliverQueuedEstimateEmails', 0) }));
vi.mock('./collections', () => ({ checkPromises: step('checkPromises', { kept: 0, missed: 0 }) }));
vi.mock('./sync-worker', () => ({
  runSyncWorker: step('runSyncWorker', { pushed: 1, voided: 0, failed: 0, parked: 0 }),
}));
vi.mock('./sync-remote', () => ({
  readRemoteChanges: step('readRemoteChanges', { conflicts: 0, madeInRemote: 0 }),
}));
vi.mock('./reminders', () => ({
  runReminders: step('runReminders', { emails: 0, queued: [] }),
  deliverReminders: step('deliverReminders', 0),
}));

const { runTick } = await import('./cron');
const STEPS = [
  'makeDueRecurringDrafts',
  'makeDueRecurringBills',
  'draftDueProgramInvoices',
  'takeInWmsBills',
  'deliverQueuedInvoiceEmails',
  'deliverQueuedEstimateEmails',
  'checkPromises',
  'runSyncWorker',
  'readRemoteChanges',
  'runReminders',
  'deliverReminders',
];

describe('Ledger scheduler tick and the access level (LC-2)', () => {
  beforeEach(() => {
    state.access = {
      [ORG.view]: 'read_only',
      [ORG.full]: 'full',
      [ORG.locked]: 'locked',
      [ORG.other]: 'full',
    };
    state.ran = {};
    state.failFor = '';
    state.rolesRemovedFor = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('N-8: every step runs for full workspaces only, view only and locked ones are skipped', async () => {
    const result = await runTick();
    expect(state.ran).toEqual(Object.fromEntries(STEPS.map((name) => [name, [ORG.full, ORG.other]])));
    expect(state.rolesRemovedFor).toEqual([ORG.full, ORG.other]);
    expect(result).toMatchObject({ orgs: 2, recurringDrafts: 2, emailsTried: 2, syncPushed: 2, failures: 0 });
  });

  it('N-8: does nothing at all when no workspace is at full access', async () => {
    state.access = { [ORG.view]: 'read_only', [ORG.locked]: 'locked' };
    expect(await runTick()).toMatchObject({ orgs: 0, failures: 0 });
    expect(state.ran).toEqual({});
    expect(state.rolesRemovedFor).toEqual([]);
  });

  it('one workspace failing does not stop the others', async () => {
    state.failFor = ORG.full;
    expect(await runTick()).toMatchObject({ orgs: 2, recurringDrafts: 1, failures: 1 });
    expect(state.ran.runSyncWorker).toEqual([ORG.other]);
  });
});
