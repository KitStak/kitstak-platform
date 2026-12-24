/**
 * Notification emails go out only for orgs where Projects is at full access (LC-2). A view only or
 * locked org gets no mail and its rows are set aside (marked handled, not emailed), so they never
 * pile up ahead of other orgs. An org whose access cannot be read gets no mail and keeps its rows
 * for the next run, and the run goes on to the other orgs.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { MailMessage, SendResult } from '@kitstak/mail';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';

const state = vi.hoisted(() => ({
  access: {} as Record<string, Access>,
  recipients: [] as { org_id: string; user_id: string }[],
  handled: [] as { ids: string[]; emailed: boolean }[],
  transactions: [] as string[],
}));

const dialect = new PgDialect();
const render = (query: SQL) => dialect.sqlToQuery(query);

function executor(orgOfTransaction: { current: string | null }) {
  return {
    execute: async (query: SQL) => {
      const { sql, params } = render(query);
      if (/^\s*update pm\.notifications/i.test(sql)) {
        state.handled.push({
          ids: params.filter((value): value is string => typeof value === 'string' && value.startsWith('n-')),
          emailed: /emailed_at = now\(\)/.test(sql),
        });
        return { rows: [] };
      }
      if (/select distinct org_id/i.test(sql)) return { rows: state.recipients };
      const orgId = params.find((value) => typeof value === 'string' && value.startsWith('org-')) as string;
      if (orgId) orgOfTransaction.current = orgId;
      if (/from core\."user"/.test(sql))
        return {
          rows: [
            {
              email: `${orgOfTransaction.current}@example.com`,
              name: 'Lauren',
              timezone: 'UTC',
              org_name: 'Team',
              role: 'member',
              active: true,
              digest: null,
              last_sent: null,
            },
          ],
        };
      if (/from pm\.notifications/.test(sql))
        return {
          rows: [
            {
              id: `n-${orgId}`,
              kind: 'assigned',
              title: 'Mike assigned you OPS-12',
              body: null,
              url: '/p/OPS/12',
            },
          ],
        };
      return { rows: [] };
    },
  };
}

vi.mock('./notification-visibility', () => ({
  visibleMailIds: vi.fn(
    async (_tx: unknown, _org: string, _user: string, _role: string, ids: string[]) => new Set(ids),
  ),
}));
// The inbox state lives in the shared service, which wants real ids: nothing here is read yet.
vi.mock('@kitstak/notifications', () => ({
  settledNotifications: vi.fn(async () => new Set<string>()),
  hasReadNotifications: vi.fn(async () => false),
}));
vi.mock('@/server/db', () => ({
  db: {
    execute: (query: SQL) => executor({ current: null }).execute(query),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const org = { current: null as string | null };
      const result = await run(executor(org));
      state.transactions.push(org.current ?? 'unknown');
      return result;
    },
  },
}));
vi.mock('@/server/env', () => ({ appUrl: () => 'https://projects.kitstak.app' }));
vi.mock('@/server/entitlements', () => ({
  orgProjectsAccess: vi.fn(async (orgId: string) => {
    const access = state.access[orgId] ?? 'full';
    if (access === 'error') throw new Error('entitlements down');
    return access;
  }),
}));

const { deliverNotificationEmails } = await import('./notification-emails');

describe('deliverNotificationEmails and the access level (LC-2)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // The test config turns allow-all on for every app (F-108); the job rule honors it (F-122).
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.access = {
      'org-broken': 'error',
      'org-view': 'read_only',
      'org-locked': 'locked',
      'org-full': 'full',
    };
    state.recipients = ['org-broken', 'org-view', 'org-locked', 'org-full'].map((org_id) => ({
      org_id,
      user_id: `user-${org_id}`,
    }));
    state.handled = [];
    state.transactions = [];
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('emails only the full org; view only and locked rows are set aside, a failed read is left alone', async () => {
    const send = vi.fn<(message: MailMessage) => Promise<SendResult>>(async () => ({
      ok: true,
      messageId: 'sent',
    }));
    const result = await deliverNotificationEmails({ ready: true, send, sleep: async () => undefined });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ to: 'org-full@example.com' });
    expect(result).toMatchObject({ sent: 1, failed: 0, held: 2 });

    // Set aside without an email: the view only and locked rows, never the broken org's.
    expect(state.handled).toContainEqual({ ids: ['n-org-view'], emailed: false });
    expect(state.handled).toContainEqual({ ids: ['n-org-locked'], emailed: false });
    expect(state.handled).toContainEqual({ ids: ['n-org-full'], emailed: true });
    expect(state.handled.flatMap((entry) => entry.ids)).not.toContain('n-org-broken');
    expect(state.transactions).not.toContain('org-broken');
  });

  it('settles hidden rows without sending their contents', async () => {
    const { visibleMailIds } = await import('./notification-visibility');
    vi.mocked(visibleMailIds).mockResolvedValueOnce(new Set());
    state.recipients = [{ org_id: 'org-full', user_id: 'user-org-full' }];
    const send = vi.fn();
    const result = await deliverNotificationEmails({ ready: true, send });
    expect(send).not.toHaveBeenCalled();
    expect(result).toMatchObject({ sent: 0, handled: 1 });
    expect(state.handled).toEqual([{ ids: ['n-org-full'], emailed: false }]);
  });

  it('reads each org once per run', async () => {
    const { orgProjectsAccess } = await import('@/server/entitlements');
    state.recipients = [
      { org_id: 'org-view', user_id: 'a' },
      { org_id: 'org-view', user_id: 'b' },
    ];
    await deliverNotificationEmails({ ready: true, send: vi.fn(), sleep: async () => undefined });
    expect(vi.mocked(orgProjectsAccess).mock.calls.filter(([org]) => org === 'org-view')).toHaveLength(1);
  });
});
