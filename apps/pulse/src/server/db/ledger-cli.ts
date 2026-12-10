/**
 * Pulse's side of a Ledger reseed, for local data only (never point it at production):
 *
 *   pnpm -F kitstak-pulse ledger:sync <org-slug>
 *     Runs the Ledger sync once, the same `runLedgerSync` a Pulse page load runs. After Ledger wipes an
 *     org's books (`pnpm -F kitstak-ledger db:seed`), it takes out the billed and cost rows of invoices,
 *     bills and expenses that no longer exist (open months only, through `deleteRevenue` and
 *     `deleteCost`, so job stats are worked out again), and after the seed it brings the fresh ones in.
 *     A run already holding the lease is waited for, up to a minute.
 *
 *   pnpm -F kitstak-pulse ledger:work <org-slug> <customer-code> <cents>
 *     Makes sure the client linked to that KitStak customer has work ready to bill: when none of its
 *     jobs has earned more than it billed, adds one approved fee row (earned, not billed) dated today
 *     on its first open job (dated today where the job's site is), through `saveRevenue`. Ledger's browser flow 4 uses it.
 *
 * Prints one line of JSON. Exits 1 on an error.
 */
import './seed/context';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { saveRevenue } from '@/server/domain/entries';
import { runLedgerSync, type LedgerSyncResultDTO } from '@/server/domain/sync-ledger';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { asSeed, closeSeed, seedContext } from './seed/context';

const LEASE_TRIES = 12;
const LEASE_WAIT_MS = 5_000;
const WORK_NOTE = 'Ready to bill check for Ledger';

const usage = 'Use: ledger-cli sync <org-slug>, or ledger-cli work <org-slug> <customer-code> <cents>.';

async function syncOnce(slug: string): Promise<LedgerSyncResultDTO> {
  const owner = await seedContext(slug);
  const ctx: DomainContext = { ...owner, actorKind: 'integration' };
  let result = await runLedgerSync(ctx, 'manual');
  for (
    let attempt = 1;
    attempt < LEASE_TRIES &&
    result.status === 'skipped' &&
    result.message.startsWith('A sync is already running');
    attempt += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, LEASE_WAIT_MS));
    result = await runLedgerSync(ctx, 'manual');
  }
  return result;
}

type ClientJob = {
  readonly job_id: string;
  readonly not_billed: string;
  readonly timezone: string;
};

/** The client's jobs Ledger can bill as Pulse work (not cancelled, not billed through a program), open ones first. */
const jobsOfCustomer = asSeed(async function jobsOfCustomer(
  orgId: string,
  code: string,
): Promise<ClientJob[]> {
  const links =
    (await db.execute<{ ok: boolean }>(sql`select to_regclass('core.record_links') is not null as ok`))
      .rows[0]?.ok === true;
  const found = await db.execute<ClientJob>(
    sql`select j.id::text as job_id, (coalesce(s.revenue_cents, 0) - coalesce(s.billed_cents, 0))::text as not_billed,
               coalesce(t.timezone, g.timezone, 'America/Chicago') as timezone
          from pulse.jobs j
          join pulse.clients c on c.org_id = j.org_id and c.id = j.client_id and c.deleted_at is null
          join core.customers k on k.org_id = c.org_id and k.id = c.core_customer_id and k.deleted_at is null
          left join pulse.job_stats s on s.org_id = j.org_id and s.job_id = j.id
          left join pulse.sites t on t.org_id = j.org_id and t.id = j.site_id
          left join pulse.settings g on g.org_id = j.org_id
         where j.org_id = ${orgId}::uuid and k.code = ${code} and j.deleted_at is null and not j.is_sample and j.status <> 'cancelled'
           ${links ? sql`and not exists (select 1 from core.record_links l where l.org_id = j.org_id and l.to_type = 'pulse_job' and l.to_id = j.id::text and l.relation = 'bills_to')` : sql``}
         order by (j.status = 'completed'), j.number`,
  );
  return found.rows;
});

async function ensureWork(
  slug: string,
  code: string,
  cents: number,
): Promise<{ added: boolean; jobId: string; notBilledCents: string }> {
  const ctx = await seedContext(slug);
  const jobs = await jobsOfCustomer(ctx.orgId, code);
  if (jobs.length === 0) throw new Error(`Customer ${code} has no open Pulse job in ${slug}.`);
  const ready = jobs.find((job) => BigInt(job.not_billed) > BigInt(0));
  if (ready) return { added: false, jobId: ready.job_id, notBilledCents: ready.not_billed };
  const job = jobs[0]!;
  await saveRevenue(ctx, {
    jobId: job.job_id,
    revenueDate: todayInZone(job.timezone),
    kind: 'fee',
    description: WORK_NOTE,
    amountCents: cents,
    approved: true,
    source: 'manual',
  });
  return {
    added: true,
    jobId: job.job_id,
    notBilledCents: (BigInt(job.not_billed) + BigInt(cents)).toString(),
  };
}

async function main(): Promise<void> {
  const [command, slug, code, amount] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  if (!slug) throw new Error(usage);
  if (command === 'sync') {
    process.stdout.write(`${JSON.stringify(await syncOnce(slug))}\n`);
    return;
  }
  if (command === 'work') {
    const cents = Number(amount);
    if (!code || !Number.isSafeInteger(cents) || cents <= 0) throw new Error(usage);
    process.stdout.write(`${JSON.stringify(await ensureWork(slug, code, cents))}\n`);
    return;
  }
  throw new Error(usage);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(
      `ledger-cli failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  })
  .finally(() => closeSeed());
