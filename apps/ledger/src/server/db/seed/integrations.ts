/**
 * Seed step 10 (docs/ledger/SPEC.md 11, the kitstak column): the invoices that come from the other
 * KitStak apps, made through the same domain functions the screens use.
 *
 *  - WMS: one draft per approved warehouse bill not exported to accounting in WMS (`applyWmsBill`;
 *    a bill is invoiced in one place only, F-125), at the bill's exact amounts. The
 *    demo bills end in months the close step already closed, so they stay drafts: a person re-dates
 *    one before sending it. Ledger never writes WMS.
 *  - Pulse: 4 invoices from Ready to bill (`draftFromPulse`), one job each for 4 customers, sent. Each
 *    line carries its Pulse job, so Pulse counts it as billed for that job on its next sync.
 *  - Programs: 2 weekly invoices for the GLOVE program (or the workspace's first program with a
 *    customer when GLOVE is not there) from its output last month (`draftFromProgram`), sent.
 *
 * Runs after the close step, so the Pulse and program invoices land in open months. Every part
 * fails soft: without WMS, Pulse or Projects it makes nothing and says so in its counts.
 */
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { orgToday } from '@/server/domain/invoices';
import { applyWmsBill, approvedBillsNotDrafted, readWmsBill } from '@/server/domain/wms-bills';
import { draftFromPulse } from '@/server/domain/pulse-invoices';
import { pulseReadyToBill } from '@/server/domain/pulse-jobs';
import {
  draftFromProgram,
  periodHolding,
  periodBefore,
  previewProgramPeriod,
  programsToBill,
  saveProgramBilling,
} from '@/server/domain/program-invoices';

const PULSE_INVOICES = 4;
const PROGRAM_INVOICES = 2;
const PROGRAM_KEY = 'GLOVE';
/** Weeks start on Monday for the seeded program. */
const MONDAY = 1;
/** How many weeks back the program step looks for output. */
const WEEKS_BACK = 8;

export interface IntegrationSeedResult {
  readonly wmsBills: number;
  readonly wmsDrafts: number;
  readonly pulseCustomersReady: number;
  readonly pulseInvoices: number;
  readonly program: string | null;
  readonly programInvoices: number;
  readonly checks: Readonly<Record<string, boolean>>;
}

/** One draft per approved bill; true when every draft total equals its bill total. */
async function seedWmsDrafts(ctx: DomainContext): Promise<{ bills: number; drafts: number; exact: boolean }> {
  const billIds = await approvedBillsNotDrafted(ctx);
  let drafts = 0;
  let exact = true;
  for (const billId of billIds) {
    const result = await applyWmsBill(ctx, billId, 'sent');
    if (result.kind !== 'drafted') continue;
    drafts += 1;
    const bill = await readWmsBill(ctx, billId);
    const total = await db.execute<{ total: string }>(
      sql`select total_cents::text as total from ledger.invoices where org_id = ${ctx.orgId}::uuid and id = ${result.invoiceId}::uuid`,
    );
    if (!bill || total.rows[0]?.total !== bill.totalCents.toString()) exact = false;
  }
  return { bills: billIds.length, drafts, exact };
}

/** Up to 4 sent invoices from Pulse Ready to bill, one job each, for different customers. */
async function seedPulseInvoices(ctx: DomainContext): Promise<{ ready: number; made: number }> {
  const ready = await pulseReadyToBill(ctx, null);
  if (ready === null) return { ready: 0, made: 0 };
  const byCustomer = new Map<string, string>();
  for (const row of ready) {
    if (!row.coreCustomerId || row.billsThroughProgram !== null || BigInt(row.notBilledCents) <= BigInt(0))
      continue;
    if (!byCustomer.has(row.coreCustomerId)) byCustomer.set(row.coreCustomerId, row.jobId);
  }
  let made = 0;
  for (const [customerId, jobId] of [...byCustomer.entries()].slice(0, PULSE_INVOICES)) {
    const id = await draftFromPulse(ctx, customerId, [jobId]);
    await sendInvoice(ctx, id, { email: false });
    made += 1;
  }
  return { ready: byCustomer.size, made };
}

/** Two sent weekly invoices for the GLOVE program (or the first program with a customer). */
async function seedProgramInvoices(ctx: DomainContext): Promise<{ program: string | null; made: number }> {
  const found = await programsToBill(ctx);
  if (!found.available) return { program: null, made: 0 };
  const program =
    found.programs.find((row) => row.key === PROGRAM_KEY && row.customerId) ??
    found.programs.find((row) => row.customerId);
  if (!program) return { program: null, made: 0 };
  await saveProgramBilling(ctx, program.id, {
    cadence: 'weekly',
    weekday: MONDAY,
    customerId: program.customerId,
    active: false,
  });
  const today = await orgToday(ctx);
  const weeks: string[] = [];
  let week = periodBefore(periodHolding(today, 'weekly', MONDAY), 'weekly');
  for (let step = 0; step < WEEKS_BACK; step += 1) {
    weeks.unshift(week);
    week = periodBefore(week, 'weekly');
  }
  let made = 0;
  for (const period of weeks) {
    if (made >= PROGRAM_INVOICES) break;
    const preview = await previewProgramPeriod(ctx, program.id, period);
    if (preview.lines.length === 0) continue;
    const id = await draftFromProgram(ctx, program.id, period);
    await sendInvoice(ctx, id, { email: false });
    made += 1;
  }
  return { program: program.key, made };
}

export async function seedIntegrations(owner: DomainContext): Promise<IntegrationSeedResult> {
  return withOrg(owner.orgId, async () => {
    const wms = await seedWmsDrafts(owner);
    const pulse = await seedPulseInvoices(owner);
    const programs = await seedProgramInvoices(owner);
    const lines = await db.execute<{ off: number; pulse_lines: number }>(
      sql`select (select count(*)::int from ledger.invoices i where i.org_id = ${owner.orgId}::uuid and i.deleted_at is null
                    and i.subtotal_cents <> (select coalesce(sum(amount_cents), 0) from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id)) as off,
                 (select count(*)::int from ledger.invoice_lines l join ledger.invoices i on i.org_id = l.org_id and i.id = l.invoice_id
                   where l.org_id = ${owner.orgId}::uuid and i.source = 'pulse' and i.status <> 'draft' and l.pulse_job_id is not null) as pulse_lines`,
    );
    const fact = lines.rows[0]!;
    return {
      wmsBills: wms.bills,
      wmsDrafts: wms.drafts,
      pulseCustomersReady: pulse.ready,
      pulseInvoices: pulse.made,
      program: programs.program,
      programInvoices: programs.made,
      checks: {
        oneDraftPerApprovedBill: wms.drafts === wms.bills,
        wmsDraftsAtExactAmounts: wms.exact,
        pulseInvoicesMade: pulse.made === Math.min(PULSE_INVOICES, pulse.ready),
        pulseLinesCarryTheirJob: fact.pulse_lines === pulse.made,
        programInvoicesMade: programs.program === null || programs.made === PROGRAM_INVOICES,
        totalsEqualLines: fact.off === 0,
      },
    };
  });
}
