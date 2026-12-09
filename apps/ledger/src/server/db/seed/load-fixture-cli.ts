/**
 * `pnpm -F kitstak-ledger db:load-fixture [--fresh | --drop]`: builds (or finds) the performance load
 * fixture on the local database, or removes it. See `load-fixture.ts`.
 */
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { dropLoadFixture, ensureLoadFixture, LOAD_FIXTURE_SLUG } from './load-fixture';

loadDotenv({ path: path.resolve(__dirname, '../../../../.env.local'), quiet: true });
loadDotenv({ path: path.resolve(__dirname, '../../../../../../.env.local'), quiet: true });

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--drop')) {
    const removed = await dropLoadFixture();
    process.stdout.write(
      removed
        ? `db:load-fixture - removed ${LOAD_FIXTURE_SLUG}\n`
        : `db:load-fixture - no ${LOAD_FIXTURE_SLUG} workspace to remove\n`,
    );
    return;
  }
  const fixture = await ensureLoadFixture({
    fresh: args.has('--fresh'),
    log: (line) => process.stdout.write(`db:load-fixture - ${line}\n`),
  });
  process.stdout.write(
    `db:load-fixture - ${fixture.built ? `built in ${fixture.seconds} s` : 'already built'}: ${JSON.stringify(fixture.counts)}\n`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    process.stderr.write(
      `db:load-fixture failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exit(1);
  });
