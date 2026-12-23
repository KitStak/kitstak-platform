/**
 * F-156: a Program file (the share report, the statement and the trends) is a read, like every other
 * download. It works on a view only plan, for the same people as on a full plan, and is refused
 * with 402 when Projects is not in the plan. The real plan gate and permission checks run; only the
 * session and the answer of the entitlements read are set here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const { getApiContext, auditDenied, access } = vi.hoisted(() => ({
  getApiContext: vi.fn(),
  auditDenied: vi.fn(),
  access: { current: 'full' as 'full' | 'read_only' | 'locked' },
}));
vi.mock('@/server/session', () => ({ getApiContext, auditDenied }));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgProjectsAccess: async () => access.current,
  // What the old check asked: true on a full plan only.
  orgHasProjectsModule: async () => access.current === 'full',
}));

const ready = await databaseReady(['pm.projects', 'pm.builds', 'pm.build_output', 'pm.program_ledger']);
const KEY = 'FILE';
const FILES = [
  ['share report CSV', 'report', '?week=2026-11-23&format=csv', 'text/csv'],
  ['share report PDF', 'report', '?week=2026-11-23&format=pdf', 'application/pdf'],
  ['statement CSV', 'statement', '?month=2026-11&format=csv', 'text/csv'],
  ['statement PDF', 'statement', '?month=2026-11&format=pdf', 'application/pdf'],
  ['trends CSV', 'trends', '?from=2026-11&to=2026-11&format=csv', 'text/csv'],
] as const;

describe.skipIf(!ready)('Program downloads and the plan (F-156)', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let member: DomainContext;
  let stranger: DomainContext;

  const as = (ctx: DomainContext | null) =>
    getApiContext.mockResolvedValue(
      ctx && {
        org: { id: ctx.orgId, slug: ctx.orgSlug },
        user: { id: ctx.userId, name: ctx.userName },
        orgRole: ctx.orgRole,
        coreAssignments: [{ app: 'core', role: 'core.member', permissions: ['core.org.read'] }],
      },
    );
  const download = async (route: (typeof FILES)[number][1], query: string): Promise<Response> => {
    const path = route === 'trends' ? 'trends' : `${KEY}/${route}`;
    const request = new Request(`https://projects.test/api/v1/programs/${path}${query}`);
    if (route === 'trends')
      return (await import('./trends/route')).GET(request, { params: Promise.resolve({}) });
    const params = Promise.resolve({ key: KEY });
    if (route === 'report') return (await import('./[key]/report/route')).GET(request, { params });
    return (await import('./[key]/statement/route')).GET(request, { params });
  };

  beforeAll(async () => {
    const programs = await import('@/server/domain/programs');
    const { fixturePayload } = await import('@/server/domain/programs/fixture');
    org = await createTestOrg('program-files');
    other = await createTestOrg('program-files-other');
    owner = await org.member('owner');
    member = await org.member('member');
    stranger = await other.member('owner');
    await programs.createProgram(
      owner,
      fixturePayload({
        key: KEY,
        name: 'File program',
        ownerId: owner.userId,
        startDate: '2026-09-01',
        withSchedule: false,
      }),
    );
  }, 120_000);

  beforeEach(() => {
    access.current = 'full';
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it.each(FILES)(
    '%s: the same file on a full plan and on a view only plan',
    async (_name, route, query, type) => {
      as(owner);
      for (const level of ['full', 'read_only'] as const) {
        access.current = level;
        const answer = await download(route, query);
        expect(answer.status, level).toBe(200);
        expect(answer.headers.get('content-type')).toContain(type);
        expect(answer.headers.get('content-disposition')).toContain('attachment');
        expect((await answer.arrayBuffer()).byteLength).toBeGreaterThan(0);
      }
    },
  );

  it.each(FILES)('%s: refused when Projects is not in the plan', async (_name, route, query) => {
    as(owner);
    access.current = 'locked';
    const answer = await download(route, query);
    expect(answer.status).toBe(402);
    expect(((await answer.json()) as { error: { code: string } }).error.code).toBe('NOT_ENTITLED');
  });

  it('view only opens a file to nobody who could not read it before', async () => {
    for (const level of ['full', 'read_only'] as const) {
      access.current = level;
      as(null);
      for (const [name, route, query] of FILES)
        expect((await download(route, query)).status, `${name}, no session, ${level}`).toBe(401);
      as(stranger);
      for (const [name, route, query] of FILES.slice(0, 4))
        expect((await download(route, query)).status, `${name}, another workspace, ${level}`).toBe(404);
      // A member has no money rights, so the statement and the charges stay closed.
      as(member);
      for (const [name, route, query] of FILES.filter(([, route]) => route === 'statement'))
        expect((await download(route, query)).status, `${name}, no money rights, ${level}`).toBe(403);
      expect((await download('report', '?week=2026-11-23&format=csv&charges=1')).status).toBe(403);
    }
  });
});
