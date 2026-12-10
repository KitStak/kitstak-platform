/**
 * "From Pulse" invoice drafts (docs/ledger/SPEC.md 9.4): Pulse jobs with work done and not billed
 * yet become one draft for a customer, one line per job at the amount not billed. A job that bills
 * through a program (`core.record_links` bills_to) is refused here: it is invoiced from its program,
 * so the work is never billed twice. Each line keeps its job (`pulse_job_id`) and its source key
 * `pulse:job:<job id>:<date>`, so once the invoice is sent Pulse counts it as billed for that job.
 */
import 'server-only';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid } from '@/server/errors';
import { formatCents } from '@/lib/money';
import { sql } from 'drizzle-orm';
import { requireRight } from './access';
import { logActivity } from './activity';
import { insertDraft, prepareDocument, type InvoiceLineInput } from './invoice-core';
import { orgToday } from './invoices';
import { asDomainError } from './posting';
import { pulseReadyToBill } from './pulse-jobs';
import { isUuid, type DomainContext } from './_shared';

export const PROGRAM_BILLED_WORDS = (program: string) =>
  `This job bills through program ${program}. Invoice it from the program.`;

const centsToPrice = (cents: bigint): string => {
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  const whole = abs / BigInt(100);
  const part = (abs % BigInt(100)).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${part}`;
};

/**
 * Drafts one invoice for `coreCustomerId` from the Pulse jobs picked (all ready jobs of that
 * customer when `jobIds` is empty). Returns the draft id.
 */
export const draftFromPulse = scoped(async function draftFromPulse(
  ctx: DomainContext,
  coreCustomerId: string,
  jobIds: readonly string[] = [],
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(coreCustomerId)) throw invalid('Pick a customer.');
  const ready = await pulseReadyToBill(ctx, coreCustomerId);
  if (ready === null) throw invalid('Pulse is not set up for this workspace.');
  const wanted = new Set(jobIds.filter(isUuid));
  const picked =
    wanted.size > 0
      ? ready.filter((row) => wanted.has(row.jobId))
      : ready.filter((row) => row.billsThroughProgram === null);
  const throughProgram = picked.find((row) => row.billsThroughProgram !== null);
  if (throughProgram) throw invalid(PROGRAM_BILLED_WORDS(throughProgram.billsThroughProgram!.name));
  if (picked.length === 0) throw invalid('This customer has no Pulse work waiting to be invoiced.');
  const today = await orgToday(ctx);
  try {
    return await db.transaction(async (tx) => {
      const fallback = await tx.execute<{ id: string }>(
        sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'revenue' and archived_at is null order by number nulls last, name limit 1`,
      );
      const accountId = fallback.rows[0]?.id ?? null;
      const lines: InvoiceLineInput[] = picked.map((job) => ({
        itemId: null,
        description: `Job ${job.jobNumber}: ${job.jobName}`.slice(0, 1000),
        quantity: '1',
        unitPrice: centsToPrice(BigInt(job.notBilledCents)),
        accountId,
        taxRateId: null,
        serviceDate: today,
        sourceRef: `pulse:job:${job.jobId}:${today}`,
        pulseJobId: job.jobId,
        amountFromSource: false,
      }));
      const poNumbers = [
        ...new Set(picked.map((job) => job.poNumber).filter((po): po is string => Boolean(po))),
      ];
      const doc = await prepareDocument(tx, ctx, {
        customerId: coreCustomerId,
        issueDate: today,
        termsId: null,
        dueDate: null,
        poNumber: poNumbers.length === 1 ? poNumbers[0]! : null,
        memo: null,
        internalNote: `From Pulse: ${picked.length} ${picked.length === 1 ? 'job' : 'jobs'}, ${formatCents(picked.reduce((sum, job) => sum + BigInt(job.notBilledCents), BigInt(0)))} not billed.`,
        lines,
      });
      const id = await insertDraft(tx, ctx, 'invoice', doc, {
        source: 'pulse',
        sourceRef: `pulse:customer:${coreCustomerId}:${today}:${picked
          .map((job) => job.jobId)
          .sort()
          .join(',')
          .slice(0, 120)}`,
      });
      if (!id) throw invalid('A draft for this Pulse work already exists. Open it from Invoices.');
      for (const job of picked) {
        await tx.execute(
          sql`insert into ledger.invoice_sources (org_id, invoice_id, invoice_line_id, source_type, source_ref, meta)
              select ${ctx.orgId}::uuid, ${id}::uuid, l.id, 'pulse_job', ${`pulse:job:${job.jobId}:${today}`}, ${JSON.stringify({ jobId: job.jobId, jobNumber: job.jobNumber })}::jsonb
                from ledger.invoice_lines l where l.org_id = ${ctx.orgId}::uuid and l.invoice_id = ${id}::uuid and l.pulse_job_id = ${job.jobId}::uuid limit 1`,
        );
      }
      await logActivity(tx, ctx, {
        verb: 'invoice.created',
        entityType: 'invoice',
        entityId: id,
        meta: { source: 'pulse', jobs: picked.map((job) => job.jobNumber) },
      });
      return id;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
