/**
 * Card notices (docs/crew/SPEC.md 4.10): the cron tells the supervisors of the person's home site once
 * when a card enters Ending soon and once when it expires, in site time. `warned_soon_at` and
 * `warned_expired_at` are the "told once" marks; changing a card's end date clears them. Only the card
 * that lasts longest per person and type is told about: a renewed card quiets the old one (its marks are
 * set without a notice). People who ended and removed people are left out.
 */
import 'server-only';
import { and, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { certificationTypes, people, personCertifications, sites } from '@/server/db/schema';
import { certNoticeDue } from '@/lib/certs';
import { routes } from '@/lib/routes';
import { decidersFor } from './deciders';
import { addNotices, noticeSubject, type NoticeInput } from './notices';
import { personName } from './schedule-dto';
import { todayInZone } from './_shared';

export interface CertNoticeResult {
  readonly soon: number;
  readonly expired: number;
  readonly notices: number;
}

export async function sendCertNotices(
  tx: Executor,
  orgId: string,
  now: Date = new Date(),
): Promise<CertNoticeResult> {
  const rows = await tx
    .select({
      id: personCertifications.id,
      personId: personCertifications.personId,
      typeId: personCertifications.typeId,
      expiresOn: personCertifications.expiresOn,
      warnedSoonAt: personCertifications.warnedSoonAt,
      warnedExpiredAt: personCertifications.warnedExpiredAt,
      warnDays: certificationTypes.warnDays,
      typeName: certificationTypes.name,
      siteId: people.homeSiteId,
      siteName: sites.name,
      timezone: sites.timezone,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
    })
    .from(personCertifications)
    .innerJoin(
      certificationTypes,
      and(
        eq(certificationTypes.orgId, personCertifications.orgId),
        eq(certificationTypes.id, personCertifications.typeId),
        isNull(certificationTypes.deletedAt),
      ),
    )
    .innerJoin(
      people,
      and(
        eq(people.orgId, personCertifications.orgId),
        eq(people.id, personCertifications.personId),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
      ),
    )
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(
      and(
        eq(personCertifications.orgId, orgId),
        isNull(personCertifications.deletedAt),
        isNotNull(personCertifications.expiresOn),
        or(isNull(personCertifications.warnedSoonAt), isNull(personCertifications.warnedExpiredAt)),
      ),
    );
  if (rows.length === 0) return { soon: 0, expired: 0, notices: 0 };
  // Every live card's end per person and type, so a renewed card quiets the old one.
  const all = await tx
    .select({
      personId: personCertifications.personId,
      typeId: personCertifications.typeId,
      expiresOn: personCertifications.expiresOn,
    })
    .from(personCertifications)
    .where(and(eq(personCertifications.orgId, orgId), isNull(personCertifications.deletedAt)));
  const longest = new Map<string, string | null>();
  for (const card of all) {
    const key = `${card.personId}|${card.typeId}`;
    const had = longest.get(key);
    if (had === undefined || (had !== null && (card.expiresOn === null || card.expiresOn > had)))
      longest.set(key, card.expiresOn);
  }
  const deciders = new Map<string, string[]>();
  const notices: NoticeInput[] = [];
  let soon = 0;
  let expired = 0;
  for (const row of rows) {
    const today = todayInZone(row.timezone, now);
    const due = certNoticeDue(
      {
        expiresOn: row.expiresOn,
        warnDays: row.warnDays,
        warnedSoonAt: row.warnedSoonAt,
        warnedExpiredAt: row.warnedExpiredAt,
      },
      today,
    );
    if (!due) continue;
    const stamp =
      due === 'expired'
        ? { warnedExpiredAt: now, warnedSoonAt: row.warnedSoonAt ?? now }
        : { warnedSoonAt: now };
    await tx
      .update(personCertifications)
      .set(stamp)
      .where(and(eq(personCertifications.orgId, orgId), eq(personCertifications.id, row.id)));
    const best = longest.get(`${row.personId}|${row.typeId}`);
    if (best === null || (best !== undefined && best > row.expiresOn!)) continue;
    if (!deciders.has(row.siteId)) deciders.set(row.siteId, await decidersFor(tx, orgId, row.siteId, null));
    const params = {
      name: personName(row),
      typeName: row.typeName,
      expiresOn: row.expiresOn,
      siteName: row.siteName,
      personId: row.personId,
    };
    for (const userId of deciders.get(row.siteId) ?? [])
      notices.push({
        userId,
        kind: due === 'expired' ? 'cert_expired' : 'cert_ending',
        params,
        url: `${routes.person(row.personId)}?tab=skills`,
        subject: noticeSubject('cert', row.personId, row.typeId),
      });
    if (due === 'expired') expired += 1;
    else soon += 1;
  }
  await addNotices(tx, orgId, notices);
  return { soon, expired, notices: notices.length };
}
