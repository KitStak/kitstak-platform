/**
 * Backfill for fix list F-73: Pulse lines that still hold the output of cancelled builds.
 *
 *   pnpm -F kitstak-pulse programs:cancelled-builds <org-slug>
 *     Dry run. Lists every live `pmb:` line of a cancelled build that still carries units or
 *     revenue, month by month, with totals for open and closed months. Writes nothing.
 *
 *   pnpm -F kitstak-pulse programs:cancelled-builds <org-slug> --apply
 *     Runs the normal Projects sync, which takes those lines off their jobs in every open month
 *     (or keeps a labor only line when the build day has time). Closed months are not touched and
 *     are listed again.
 *
 *   pnpm -F kitstak-pulse programs:cancelled-builds <org-slug> --apply --include-closed [--reason "..."]
 *     Also fixes lines in months closed in Pulse, all in one transaction: each month is reopened with
 *     the reason, its lines fixed, its rollups worked out again, and closed again. The close board
 *     shows who reopened it and why. Needs the Pulse owner. Months closed through KitStak Ledger are
 *     never changed here: reopen them in Ledger first.
 *
 *   Options: --as <email> acts as that member (default: the first owner of the org).
 *
 * Changing a closed month changes numbers that were already reported: that month's revenue, job and
 * client profit go down, and the company bridge with them. The snapshot stored when the month
 * closed keeps the totals as first closed. Invoices or statements already sent from those numbers
 * are not changed here. Agree on that with whoever closes the books before using --include-closed.
 *
 * Against production: node deploy/with-prod-db.mjs pnpm -F kitstak-pulse programs:cancelled-builds <org-slug>
 * Safe to run again. Exits 1 on an error, and 3 when affected lines remain after an apply.
 */
import './seed/context';
import { formatMoney } from '@/lib/format';
import {
  backfillCancelledBuildLines,
  type CancelledBuildLine,
  type CancelledBuildScan,
} from '@/server/domain/cancelled-builds';
import { closeSeed, seedContext } from './seed/context';

const USAGE =
  'Use: cancelled-builds-cli <org-slug> [--apply] [--include-closed] [--reason "..."] [--as <email>]';

function print(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function money(cents: string): string {
  return formatMoney(cents);
}

function printScan(title: string, scan: CancelledBuildScan): void {
  print(title);
  if (scan.lines.length === 0) {
    print('  No line holds output of a cancelled build.');
    return;
  }
  const byMonth = new Map<string, CancelledBuildLine[]>();
  for (const line of scan.lines) byMonth.set(line.month, [...(byMonth.get(line.month) ?? []), line]);
  for (const [month, lines] of byMonth) {
    const state = lines[0]!.closed
      ? `closed (${lines[0]!.closedVia === 'ledger' ? 'through Ledger' : 'in Pulse'})`
      : 'open';
    print(`  ${month}  ${state}`);
    for (const line of lines) {
      const what = line.action === 'remove' ? 'remove' : `zero output, keep ${line.hours} h`;
      const job = line.jobLive ? line.jobNumber : `${line.jobNumber} (deleted job, not counted)`;
      print(
        `    ${line.workDate}  ${job.padEnd(10)}  ${(line.buildKey ?? line.buildId).padEnd(14)}  ${line.unitsGood.padStart(12)} units  ${money(line.revenueCents).padStart(14)}  ${what}`,
      );
    }
  }
  print(
    `  Open months:   ${scan.open.lines} lines, ${scan.open.units} units, ${money(scan.open.revenueCents)}`,
  );
  print(
    `  Closed months: ${scan.closed.lines} lines, ${scan.closed.units} units, ${money(scan.closed.revenueCents)}`,
  );
  if (scan.notCounted > 0) print(`  On deleted jobs (not counted): ${scan.notCounted} lines`);
}

function argValue(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index < 0) return null;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value. ${USAGE}`);
  return value;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const known = new Set(['--apply', '--include-closed', '--reason', '--as']);
  const valued = new Set(['--reason', '--as']);
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg.startsWith('--')) {
      if (!known.has(arg)) throw new Error(`Unknown option ${arg}. ${USAGE}`);
      if (valued.has(arg)) index += 1;
      continue;
    }
    words.push(arg);
  }
  const [slug, extra] = words;
  if (!slug || extra) throw new Error(USAGE);
  const apply = args.includes('--apply');
  const includeClosed = args.includes('--include-closed');
  if (includeClosed && !apply) throw new Error(`--include-closed only works with --apply. ${USAGE}`);

  const ctx = await seedContext(slug, argValue(args, '--as'));
  print(
    `Workspace: ${ctx.orgSlug}, acting as ${ctx.userName}. ${apply ? (includeClosed ? 'Apply, closed months too.' : 'Apply, open months only.') : 'Dry run: nothing is written.'}`,
  );
  const result = await backfillCancelledBuildLines(ctx, {
    apply,
    includeClosed,
    reason: argValue(args, '--reason'),
  });

  printScan(apply ? 'Before:' : 'Lines that still hold output of a cancelled build:', result.before);
  if (!apply) {
    if (result.before.lines.length > 0)
      print(
        'Run again with --apply to fix the open months. Closed months need --include-closed as well (read the header of this file first).',
      );
    return;
  }
  if (result.sync) print(`Projects sync: ${result.sync.status}. ${result.sync.message}`);
  if (result.closedFixed.lines > 0)
    print(
      `Closed months reopened, fixed and closed again: ${result.closedFixed.months.join(', ')} (${result.closedFixed.lines} lines, ${money(result.closedFixed.revenueCents)}).`,
    );
  for (const left of result.closedLeft)
    print(`Left as it is: ${left.month}, ${left.lines} lines, ${money(left.revenueCents)}. ${left.reason}`);
  printScan('After:', result.after);
  if (result.after.lines.length > 0) process.exitCode = 3;
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `cancelled-builds-cli failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
