/**
 * The demo day top up (round 2 review: "a floor where nobody came to work"). A seed writes punches up to the
 * moment it runs, so the next morning Home showed nobody on site and yesterday's second shift with no clock
 * outs. This tops each seeded org's clock story up to now, from yesterday on, through the same punch path:
 *   - yesterday's open shifts get their clock outs, except the one forgotten clock out the story keeps;
 *   - today's first shift is in on time, two come in late, one called in sick (kitstak, phase3.ts);
 *   - the attendance rollover then works the days it has not seen yet.
 * Idempotent (fixed client refs). Local databases only: refuses production. Run by `pnpm -F kitstak-crew
 * db:demo-day` and, in `next dev`, by the timer in `src/instrumentation.ts` (off with CREW_DEMO_DAY=0).
 */
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { asSystem, withOrg } from '@/server/db/scope';
import { people, sites } from '@/server/db/schema';
import { todayInZone } from '@/server/domain/_shared';
import { rolloverSite } from '@/server/domain/attendance-engine';
import { addDays } from '@/lib/dates';
import { orgBySlug, seedContext } from './context';
import { seedPhase3 } from './phase3';
import { SMALL_ORG_PLANS, isSmallOrgSlug } from './small-org-plans';
import { storyCrew, writePunches } from './small-org-story';

export const DEMO_SLUGS = ['kitstak', 'northwind-robotics', 'crew-only'] as const;

export interface DemoDayResult {
  readonly slug: string;
  readonly punches: number;
  readonly rolled: number;
  readonly skipped?: string;
}

/** True when the org has Crew people (the seed made them; an empty workspace is left alone). */
const hasSeed = (orgId: string) =>
  asSystem('demo day: is this a seeded workspace', async () => {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(people)
      .where(and(eq(people.orgId, orgId), isNull(people.deletedAt)));
    return (row?.n ?? 0) > 0;
  });

export async function topUpDemoDay(slug: string): Promise<DemoDayResult> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew demo day never runs in production.');
  const org = await orgBySlug(slug);
  if (!org) return { slug, punches: 0, rolled: 0, skipped: 'no such workspace' };
  if (!(await hasSeed(org.id))) return { slug, punches: 0, rolled: 0, skipped: 'not seeded' };
  const ctx = await seedContext(slug);
  const siteRows = await asSystem('demo day: sites', () =>
    db
      .select()
      .from(sites)
      .where(and(eq(sites.orgId, org.id), isNull(sites.deletedAt), eq(sites.isSample, false))),
  );
  let punches = 0;
  if (isSmallOrgSlug(slug)) {
    const plan = SMALL_ORG_PLANS[slug];
    const site = siteRows.find((row) => row.code.toUpperCase() === plan.site.code);
    if (site) {
      const crew = (await storyCrew(ctx, site)).map((row) => row.id);
      punches = await writePunches(ctx, plan, site, crew, addDays(todayInZone(site.timezone), -1));
    }
  } else {
    const zone = siteRows[0]?.timezone ?? 'America/New_York';
    punches = (await seedPhase3(ctx, { topUpFrom: addDays(todayInZone(zone), -1) })).punches;
  }
  let rolled = 0;
  for (const site of siteRows) {
    const result = await withOrg(org.id, () => db.transaction((tx) => rolloverSite(tx, org.id, site.id, {})));
    rolled += result.days;
  }
  return { slug, punches, rolled };
}

export async function topUpAllDemoDays(): Promise<DemoDayResult[]> {
  const out: DemoDayResult[] = [];
  for (const slug of DEMO_SLUGS) out.push(await topUpDemoDay(slug));
  return out;
}
