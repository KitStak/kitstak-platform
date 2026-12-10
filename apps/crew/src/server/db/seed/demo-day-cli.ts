/**
 * `pnpm -F kitstak-crew db:demo-day`: tops the seeded demo workspaces up to now (see demo-day.ts).
 * `--org=<slug>` limits it to one workspace. Local databases only.
 */
import { closeSeed } from './context';
import { DEMO_SLUGS, topUpAllDemoDays, topUpDemoDay } from './demo-day';

async function main(): Promise<void> {
  const arg = process.argv.find((value) => value.startsWith('--org='));
  const slug = arg?.slice('--org='.length);
  if (slug && !(DEMO_SLUGS as readonly string[]).includes(slug))
    throw new Error(`The demo day knows ${DEMO_SLUGS.join(', ')}.`);
  const results = slug ? [await topUpDemoDay(slug)] : await topUpAllDemoDays();
  for (const row of results) {
    process.stdout.write(
      row.skipped
        ? `${row.slug}: skipped (${row.skipped})\n`
        : `${row.slug}: ${row.punches} punches stored, ${row.rolled} days rolled\n`,
    );
  }
}

main()
  .catch((error: unknown) => {
    process.stderr
      .write(`db:demo-day failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}
`);
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
