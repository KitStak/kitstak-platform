/**
 * Backfill for fix list F-73: Pulse lines that still hold the output of cancelled builds.
 *
 *   pnpm -F kitstak-pulse programs:cancelled-builds <org-slug>
 *     Dry run. Lists every live `pmb:` line of a cancelled build that still carries units or
 *     revenue, month by month, with totals for open and closed months, and the credit a run with
 *     --credit-closed would post for each job and closed month. Writes nothing.
 *
 *   pnpm -F kitstak-pulse programs:cancelled-builds <org-slug> --apply
 *     Runs the normal Projects sync, which takes those lines off their jobs in every open month
 *     (or keeps a labor only line when the build day has time). Closed months are not touched and
 *     are listed again.
 *
 *   pnpm -F kitstak-pulse programs:cancelled-builds <org-slug> --apply --credit-closed
 *     Also posts, for each job and closed month with such lines, one credit on the job dated today
 *     in the current month: a revenue row of kind credit for minus the revenue of those lines.
 *     Needs a member who may log revenue (manager or above). Refused when the current month is
 *     closed.
 *
 *   Options: --as <email> acts as that member (default: the first owner of the org).
 *
 * Closed months are never changed, whether Pulse or KitStak Ledger closed them: their lines, rollups
 * and reports stay as first closed, and the correction shows in the current month. Units are not
 * credited, only revenue, so the closed months keep counting the units of those builds. A credit
 * covers the lines named in its meta, so a second run posts nothing new.
 *
 * Against production: node deploy/with-prod-db.mjs pnpm -F kitstak-pulse programs:cancelled-builds <org-slug>
 * Safe to run again. Exits 1 on an error, and 3 when lines with no fix or credit remain after an apply.
 */
import './seed/context';
import { formatMoney } from '@/lib/format';
import {
  backfillCancelledBuildLines,
  type CancelledBuildCredit,
  type CancelledBuildLine,
  type CancelledBuildScan,
} from '@/server/domain/cancelled-builds';
import { closeSeed, seedContext } from './seed/context';

const USAGE = 'Use: cancelled-builds-cli <org-slug> [--apply] [--credit-closed] [--as <email>]';

function print(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function money(cents: string): string {
  return formatMoney(cents);
}

function lineAction(line: CancelledBuildLine): string {
  if (!line.closed)
    return line.action === 'remove' ? 'sync removes it' : `sync zeroes output, keeps ${line.hours} h`;
  return line.creditRef ? `credited (${line.creditRef})` : 'waiting for a credit';
}

function printScan(title: string, scan: CancelledBuildScan): void {
  print(title);
  if (scan.lines.length === 0) {
    print('  No line holds output of a cancelled build.');
  } else {
    const byMonth = new Map<string, CancelledBuildLine[]>();
    for (const line of scan.lines) byMonth.set(line.month, [...(byMonth.get(line.month) ?? []), line]);
    for (const [month, lines] of byMonth) {
      const state = lines[0]!.closed
        ? `closed (${lines[0]!.closedVia === 'ledger' ? 'through Ledger' : 'in Pulse'})`
        : 'open';
      print(`  ${month}  ${state}`);
      for (const line of lines) {
        const job = line.jobLive ? line.jobNumber : `${line.jobNumber} (deleted job, not counted)`;
        print(
          `    ${line.workDate}  ${job.padEnd(10)}  ${(line.buildKey ?? line.buildId).padEnd(14)}  ${line.unitsGood.padStart(12)} units  ${money(line.revenueCents).padStart(14)}  ${lineAction(line)}`,
        );
      }
    }
    print(
      `  Open months (fixed by the sync):  ${scan.open.lines} lines, ${scan.open.units} units, ${money(scan.open.revenueCents)}`,
    );
    print(
      `  Closed months, no credit yet:     ${scan.closed.lines} lines, ${scan.closed.units} units, ${money(scan.closed.revenueCents)}`,
    );
    print(
      `  Closed months, credited:          ${scan.credited.lines} lines, ${scan.credited.units} units, ${money(scan.credited.revenueCents)}`,
    );
    if (scan.notCounted > 0) print(`  On deleted jobs (not counted): ${scan.notCounted} lines`);
  }
  for (const credit of scan.credits.filter((row) => row.stale))
    print(
      `  Check credit ${credit.ref} on ${credit.jobNumber} (${money(credit.amountCents)}, ${credit.revenueDate}): a line it covers no longer holds output in a closed month, so that revenue may now be taken off twice.`,
    );
}

function printCredits(title: string, credits: readonly CancelledBuildCredit[]): void {
  print(title);
  for (const credit of credits)
    print(
      `  ${credit.jobNumber.padEnd(10)}  lines of ${credit.month} (${credit.lines})  ${money(credit.amountCents).padStart(14)}  dated ${credit.revenueDate}  ${credit.ref}`,
    );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const known = new Set(['--apply', '--credit-closed', '--as']);
  const valued = new Set(['--as']);
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg.startsWith('--')) {
      if (!known.has(arg)) throw new Error(`Unknown option ${arg}. ${USAGE}`);
      if (valued.has(arg)) {
        const value = args[index + 1];
        if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value. ${USAGE}`);
        index += 1;
      }
      continue;
    }
    words.push(arg);
  }
  const [slug, extra] = words;
  if (!slug || extra) throw new Error(USAGE);
  const apply = args.includes('--apply');
  const creditClosed = args.includes('--credit-closed');
  if (creditClosed && !apply) throw new Error(`--credit-closed only works with --apply. ${USAGE}`);
  const asIndex = args.indexOf('--as');

  const ctx = await seedContext(slug, asIndex >= 0 ? args[asIndex + 1]! : null);
  print(
    `Workspace: ${ctx.orgSlug}, acting as ${ctx.userName}. ${apply ? (creditClosed ? 'Apply, with credits for closed months.' : 'Apply, open months only.') : 'Dry run: nothing is written.'}`,
  );
  const result = await backfillCancelledBuildLines(ctx, { apply, creditClosed });

  printScan(apply ? 'Before:' : 'Lines that still hold output of a cancelled build:', result.before);
  if (!apply) {
    if (result.credits.length > 0)
      printCredits(`Credits --credit-closed would post, dated ${result.creditDate}:`, result.credits);
    if (result.creditBlocked) print(result.creditBlocked);
    if (result.before.open.lines > 0 || result.credits.length > 0)
      print(
        'Run again with --apply to fix the open months, and add --credit-closed to post the credits (read the header of this file first).',
      );
    return;
  }
  if (result.sync) print(`Projects sync: ${result.sync.status}. ${result.sync.message}`);
  if (result.creditsPosted)
    printCredits(
      result.credits.length > 0
        ? 'Credits posted:'
        : 'Credits posted: none, every closed month line already has one.',
      result.credits,
    );
  for (const left of result.closedLeft)
    print(`Left as it is: ${left.month}, ${left.lines} lines, ${money(left.revenueCents)}. ${left.reason}`);
  printScan('After:', result.after);
  if (result.after.open.lines > 0 || result.closedLeft.some((left) => left.revenueCents !== '0'))
    process.exitCode = 3;
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `cancelled-builds-cli failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
