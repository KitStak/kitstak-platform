/**
 * In app notices against the local database (round 2 review: "31 new notices, 4 copies of the same
 * ask, 2 identical reopen notices"). Proves:
 *   - a newer notice about the same thing (its subject) takes the place of the older one for that reader;
 *   - a time off ask leaves every other supervisor's list once one of them decides it;
 *   - older rows with the very same words (from before subjects) show once;
 *   - nobody sees another reader's notices.
 * Runs with the database guard on. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { addNotices, listMyNotices, noticeSubject, unreadNoticeCount } from './notices';
import { createPerson } from './people';
import { setMemberRole } from './roles';
import { ensureSetup } from './settings';
import { decideTimeOff, requestTimeOff } from './time-off';
import { listTimeOffTypes, saveTimeOffType } from './time-off-balances';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Crew notices: one per subject, gone once decided', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let first: DomainContext;
  let second: DomainContext;
  let site: string;
  let personId: string;
  let typeId: string;

  beforeAll(async () => {
    org = await createTestOrg('crew-notices');
    owner = await org.member('owner', 'Notice Owner');
    first = await org.member('member', 'Notice Supervisor One');
    second = await org.member('member', 'Notice Supervisor Two');
    site = (await ensureSetup(owner.orgId, { timezone: 'America/Chicago' })).defaultSite.id;
    await setMemberRole(owner, { userId: first.userId, role: 'supervisor', siteIds: [site] });
    await setMemberRole(owner, { userId: second.userId, role: 'supervisor', siteIds: [site] });
    personId = (
      await createPerson(owner, { number: '6601', firstName: 'Nadia', lastName: 'Okoro', homeSiteId: site })
    ).id;
    const types = await listTimeOffTypes(owner);
    typeId =
      types.find((type) => type.code === 'PTO')?.id ??
      (await saveTimeOffType(owner, { code: 'PTO', name: 'Paid time off', paid: true, usesBalance: false }))
        .id;
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('keeps one notice per subject for a reader', async () => {
    const subject = noticeSubject('week', site, '2026-11-22');
    const reopen = (reason: string) => ({
      userId: first.userId,
      kind: 'week_reopened' as const,
      params: { siteName: 'Main', weekStart: '2026-11-22', name: 'Pat', reason },
      url: '/time',
      subject,
    });
    await withOrg(owner.orgId, () => addNotices(db, owner.orgId, [reopen('a missed meal break to fix.')]));
    await withOrg(owner.orgId, () => addNotices(db, owner.orgId, [reopen('a missed meal break to fix.')]));
    const mine = (await listMyNotices(first)).items.filter((item) => item.kind === 'week_reopened');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.body).not.toContain('..');
    expect((await listMyNotices(second)).items.some((item) => item.kind === 'week_reopened')).toBe(false);
  });

  it('shows an older notice with the very same words once', async () => {
    const legacy = {
      userId: second.userId,
      kind: 'week_approved' as const,
      params: { siteName: 'Main', weekStart: '2026-11-15', name: 'Pat', hours: '40.00', people: 1 },
      url: '/time/export',
    };
    await withOrg(owner.orgId, () => addNotices(db, owner.orgId, [legacy, legacy]));
    const approved = (await listMyNotices(second)).items.filter((item) => item.kind === 'week_approved');
    expect(approved).toHaveLength(1);
  });

  it('takes a time off ask off every list once one supervisor decides it', async () => {
    const day = addDays(new Date().toISOString().slice(0, 10), 20);
    const asked = await requestTimeOff(owner, {
      personId,
      typeId,
      startDate: day,
      endDate: day,
      reason: 'Doctor visit',
    });
    expect(asked.status).toBe('pending');
    const askedOf = async (ctx: DomainContext) =>
      (await listMyNotices(ctx)).items.filter((item) => item.kind === 'time_off_asked');
    expect(await askedOf(first)).toHaveLength(1);
    expect(await askedOf(second)).toHaveLength(1);
    const before = await unreadNoticeCount(second);
    await decideTimeOff(first, { requestId: asked.id, approve: true });
    expect(await askedOf(first)).toHaveLength(0);
    expect(await askedOf(second)).toHaveLength(0);
    expect(await unreadNoticeCount(second)).toBe(before - 1);
  });
});
