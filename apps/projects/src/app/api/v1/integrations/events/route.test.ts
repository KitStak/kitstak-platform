/**
 * The scheduler heartbeat (LC-2): one org failing never stops the others, skipped program sweeps
 * are counted, and the emails still go out at the end of the run.
 */
import { requestOrg } from '@kitstak/db/request-pool';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORGS = ['org-a', 'org-b', 'org-c', 'org-d'];

const state = vi.hoisted(() => ({
  swept: [] as string[],
  env: {
    DATABASE_URL: 'postgres://postgres@localhost/demo',
    CRON_SECRET: 'cron-secret',
    BETTER_AUTH_SECRET: 'x',
  },
}));

const dialect = new PgDialect();

vi.mock('@/server/db', () => ({
  db: {
    execute: async (query: SQL) => {
      const { sql, params } = dialect.sqlToQuery(query);
      if (/core\.workspaces_due/.test(sql)) {
        if (params[0] === 'programs') return { rows: ORGS.map((org_id) => ({ org_id })) };
        return { rows: params[0] === 'mail' ? [{ org_id: 'org-d' }] : [] };
      }
      if (/from pm\.projects/.test(sql)) return { rows: ORGS.map((org_id) => ({ org_id })) };
      const orgId = params[0] as string;
      if (orgId === 'org-a') throw new Error('Private details', { cause: { code: 'ECONNRESET' } });
      return { rows: [{ slug: orgId, user_id: `owner-${orgId}` }] };
    },
  },
}));
vi.mock('@/server/env', () => ({ env: state.env }));
vi.mock('@/server/domain/automation-sweep', () => ({
  orgsWithScheduledAutomations: async () => [],
  sweepAutomations: async () => 0,
}));
vi.mock('@/server/integrations/events', () => ({
  orgsWithPendingEvents: async () => [],
  drainIntegrationEvents: async () => 0,
}));
vi.mock('@/server/integrations/record-triggers', () => ({ orgsWithRecordTriggers: async () => [] }));
vi.mock('@/server/domain/programs', () => ({
  runProgramSweep: vi.fn(async (ctx: { orgId: string }) => {
    if (requestOrg() !== ctx.orgId) throw new Error('Missing sweep scope');
    state.swept.push(ctx.orgId);
    if (ctx.orgId === 'org-b') throw new Error('sweep broke');
    if (ctx.orgId === 'org-c') return { generated: 0, settled: 0, skipped: true };
    return { generated: 1, settled: 0 };
  }),
}));
vi.mock('@/server/domain/notification-emails', () => ({
  deliverNotificationEmails: vi.fn(async () => ({ sent: 0, failed: 0, handled: 0 })),
}));
vi.mock('@kitstak/pm-bridge/wake', () => ({ EVENT_WAKE_HEADER: 'x-wake', verifyEventWake: () => false }));

const { GET } = await import('./route');
const { deliverNotificationEmails } = await import('@/server/domain/notification-emails');

describe('GET /api/v1/integrations/events (scheduler)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.swept = [];
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it.each(['postgres', 'kitstak_projects'])(
    'keeps going when one org fails, counts skipped sweeps and still sends the emails (%s)',
    async (login) => {
      state.env.DATABASE_URL = 'postgres://' + login + '@localhost/demo';
      const response = await GET(
        new Request('https://projects.kitstak.app/api/v1/integrations/events', {
          headers: { authorization: 'Bearer cron-secret' },
        }),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { data: { orgs: number; programsSkipped: number } };
      expect(body.data).toMatchObject({ orgs: 4, programsSkipped: 1 });
      expect(state.swept).toEqual(['org-b', 'org-c', 'org-d']);
      expect(deliverNotificationEmails).toHaveBeenCalledTimes(1);
      expect(vi.mocked(console.warn).mock.calls).toEqual([
        ['[projects] scheduler run failed for an org', { reason: 'connection_failed' }],
        ['[projects] scheduler run failed for an org', { reason: 'unexpected' }],
      ]);
    },
  );
});
