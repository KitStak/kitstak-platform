/**
 * Runs the attendance day rollover for one site now (docs/crew/SPEC.md 4.7), the same work the
 * scheduler tick does after 03:00 site time, without waiting for the clock. Local dev and the browser
 * checks (e2e/time-off.spec.ts) use it to work a past day on demand.
 *
 *   pnpm -F kitstak-crew db:rollover --site=MLT1 [--from=YYYY-MM-DD] [--org=kitstak]
 *
 * `--from` works every day from that date up to yesterday (site time) again, even days the rollover
 * already worked; without it, only the days after the site's last rollover. Prints the result as JSON.
 */
import { closeSeed, orgBySlug } from './context';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { sites } from '@/server/db/schema';
import { rolloverSite } from '@/server/domain/attendance-engine';
import { isRealDate } from '@/lib/dates';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const slug = argument('org') ?? 'kitstak';
  const code = argument('site');
  const from = argument('from');
  if (!code) throw new Error('Name the site: --site=MLT1');
  if (from !== undefined && !isRealDate(from))
    throw new Error(`--from must be a date like 2026-11-30, not ${from}`);
  const org = await orgBySlug(slug);
  if (!org) throw new Error(`No org ${slug}.`);
  const result = await withOrg(org.id, async () => {
    const [site] = await db
      .select({ id: sites.id })
      .from(sites)
      .where(
        and(
          eq(sites.orgId, org.id),
          sql`upper(${sites.code}) = ${code.toUpperCase()}`,
          isNull(sites.deletedAt),
        ),
      );
    if (!site) throw new Error(`No site ${code} in ${slug}.`);
    return db.transaction((tx) => rolloverSite(tx, org.id, site.id, from ? { from } : {}));
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `db:rollover failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
