/**
 * Program cadence invoicing (docs/ledger/SPEC.md 9.5). A KitStak Projects program bills its customer
 * once per period (weekly or monthly, set in Ledger per program): one draft with a line per variant
 * (units built, at the price logged) and a line per program fee. The money comes from Projects as
 * stored (`pm.build_output` snapshots and `pm.program_ledger` fees) through `@kitstak/pm-bridge`.
 *
 * Never twice: every output row (`pmo:<id>`) and every fee (`pmf:...`) gets an active
 * `invoice_sources` row, and the live unique index on (org, source type, source ref) refuses a
 * second one. A later draft for the same period picks up only rows no live invoice has. Voiding or
 * deleting the invoice frees them. A minimum top up waits for the program month to be closed.
 * Lines carry the Pulse job the program bills to (`bills_to`), so Pulse counts the work as billed.
 *
 * Fail soft: without Projects or the program tables, `programsToBill` answers `available: false`.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import {
  listBillablePrograms,
  readProgramMoney,
  type BillableProgram,
  type BridgeExecutor,
  type ProgramFeeRow,
  type ProgramOutputRow,
} from '@kitstak/pm-bridge';
import { db } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { invalid, notFound } from '@/server/errors';
import { orgSiblingLevel } from '@/server/entitlements';
import { addDays, addMonthsClamped, daysInMonth, formatIsoDate, isIsoDate, weekdayOf } from '@/lib/dates';
import { formatCents, mulQuantityPrice, pow10, toScaled } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { insertDraft, prepareDocument, type InvoiceLineInput } from './invoice-core';
import { orgToday } from './invoices';
import { pulseJobsAvailable } from './pulse-jobs';
import { asDomainError } from './posting';
import { isUuid, type DomainContext } from './_shared';

const bridgeDb = (): BridgeExecutor => db as unknown as BridgeExecutor;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const QTY_SCALE = 3;

export type Cadence = 'weekly' | 'monthly';

export interface ProgramBillingSettings {
  readonly cadence: Cadence;
  /** 0 Sunday to 6 Saturday: the first day of a weekly period. */
  readonly weekday: number;
  readonly customerId: string | null;
  readonly active: boolean;
  readonly lastPeriodStart: string | null;
}

export interface ProgramToBill {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly billsToJob: boolean;
  readonly settings: ProgramBillingSettings;
  /** The last finished period and the one running now, newest first. */
  readonly periods: readonly { readonly period: string; readonly label: string }[];
}

export type ProgramsToBill =
  { readonly available: false } | { readonly available: true; readonly programs: readonly ProgramToBill[] };

export interface PeriodRange {
  readonly period: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
}

/** `YYYY-MM` is a month; `YYYY-MM-DD` is the 7 day week starting that day. */
export function periodRange(period: string): PeriodRange | null {
  if (MONTH.test(period)) {
    const [year, month] = period.split('-').map(Number) as [number, number];
    const from = `${period}-01`;
    const to = `${period}-${String(daysInMonth(year, month)).padStart(2, '0')}`;
    const label = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return { period, from, to, label };
  }
  if (isIsoDate(period)) {
    const to = addDays(period, 6);
    return { period, from: period, to, label: `Week of ${formatIsoDate(period)}` };
  }
  return null;
}

/** The period that holds `day` for these settings. */
export function periodHolding(day: string, cadence: Cadence, weekday: number): string {
  if (cadence === 'monthly') return day.slice(0, 7);
  const back = (weekdayOf(day) - weekday + 7) % 7;
  return addDays(day, -back);
}

/** The period just before `period`. */
export function periodBefore(period: string, cadence: Cadence): string {
  return cadence === 'monthly' ? addMonthsClamped(`${period}-01`, -1).slice(0, 7) : addDays(period, -7);
}

const DEFAULT_SETTINGS: ProgramBillingSettings = {
  cadence: 'monthly',
  weekday: 1,
  customerId: null,
  active: false,
  lastPeriodStart: null,
};

async function settingsFor(
  ctx: DomainContext,
  programIds: readonly string[],
): Promise<Map<string, ProgramBillingSettings>> {
  if (programIds.length === 0) return new Map();
  const rows = await db.execute<{
    program_id: string;
    cadence: Cadence;
    weekday: number | null;
    customer_id: string | null;
    active: boolean;
    last_period_start: string | null;
  }>(
    sql`select program_id::text, cadence, weekday, customer_id::text, active, last_period_start::text from ledger.program_billing
         where org_id = ${ctx.orgId}::uuid and program_id in (${sql.join(
           programIds.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})`,
  );
  return new Map(
    rows.rows.map((row) => [
      row.program_id,
      {
        cadence: row.cadence,
        weekday: row.weekday ?? 1,
        customerId: row.customer_id,
        active: row.active,
        lastPeriodStart: row.last_period_start,
      },
    ]),
  );
}

/** Billing programs reads Projects to write invoices from it, so it needs Projects at full access (CR-4). */
async function programsAvailable(ctx: DomainContext): Promise<boolean> {
  try {
    return (await orgSiblingLevel(ctx.orgId, ...integration('ledger.projects.programs', 'write'))) === 'full';
  } catch (error) {
    console.error(
      '[ledger] program billing availability failed',
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

async function readPrograms(
  ctx: DomainContext,
  ids: readonly string[] | null,
): Promise<readonly BillableProgram[] | null> {
  if (!(await programsAvailable(ctx))) return null;
  try {
    const found = await asSystem(
      'sibling read: this workspace own Projects programs to bill (the pm schema has no Ledger policy)',
      () => listBillablePrograms(bridgeDb(), ctx.orgId, ids),
    );
    return found.available ? found.programs : null;
  } catch (error) {
    console.error('[ledger] program list failed', error instanceof Error ? error.message : error);
    return null;
  }
}

/** The programs of this workspace with their Ledger billing settings ("From program" on New invoice). */
export const programsToBill = scoped(async function programsToBill(
  ctx: DomainContext,
): Promise<ProgramsToBill> {
  await requireRight(ctx, 'invoice:write');
  const programs = await readPrograms(ctx, null);
  if (programs === null) return { available: false };
  const settings = await settingsFor(
    ctx,
    programs.map((p) => p.id),
  );
  const customerIds = [
    ...new Set(
      [...programs.map((p) => p.customerId), ...[...settings.values()].map((s) => s.customerId)].filter(
        (id): id is string => isUuid(id),
      ),
    ),
  ];
  const names = customerIds.length
    ? await db.execute<{ id: string; name: string }>(
        sql`select id::text, name from core.customers where id in (${sql.join(
          customerIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      )
    : { rows: [] as { id: string; name: string }[] };
  const nameOf = new Map(names.rows.map((row) => [row.id, row.name]));
  const today = await orgToday(ctx);
  return {
    available: true,
    programs: programs.map((program) => {
      const own = settings.get(program.id) ?? { ...DEFAULT_SETTINGS, customerId: null };
      const customerId = own.customerId ?? program.customerId;
      const now = periodHolding(today, own.cadence, own.weekday);
      const last = periodBefore(now, own.cadence);
      return {
        id: program.id,
        key: program.key,
        name: program.name,
        customerId,
        customerName: customerId ? (nameOf.get(customerId) ?? null) : null,
        billsToJob: program.billsToJobId !== null,
        settings: own,
        periods: [last, now].map((period) => ({ period, label: periodRange(period)!.label })),
      };
    }),
  };
});

/** Saves how a program bills: weekly or monthly, from which weekday, to which customer, and on or off. */
export const saveProgramBilling = scoped(async function saveProgramBilling(
  ctx: DomainContext,
  programId: string,
  input: {
    readonly cadence: Cadence;
    readonly weekday: number;
    readonly customerId: string | null;
    readonly active: boolean;
  },
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(programId)) throw notFound('That program');
  if (input.cadence !== 'weekly' && input.cadence !== 'monthly')
    throw invalid('Pick weekly or monthly.', { cadence: 'Pick one.' });
  if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6)
    throw invalid('Pick the day a week starts.', { weekday: 'Pick a day.' });
  if (input.customerId !== null && !isUuid(input.customerId))
    throw invalid('Pick the customer again.', { customerId: 'Pick a customer.' });
  const [program] = (await readPrograms(ctx, [programId])) ?? [];
  if (!program) throw notFound('That program');
  if (input.active && !(input.customerId ?? program.customerId))
    throw invalid('Pick the customer this program bills before turning it on.', {
      customerId: 'Needed to bill.',
    });
  // A program bills only a live customer of this workspace (fix list F-129). The database trigger
  // refuses another workspace's customer too, but not a deleted one, and not with a plain message.
  // The one save that skips the read: turning billing off and keeping the customer already saved
  // (`program.customerId` is the Projects default, so the saved row is what counts), so a program
  // whose customer was deleted can still be switched off. Billing on always needs a live customer.
  const [saved] = (
    await db.execute<{ customer_id: string | null }>(
      sql`select customer_id::text as customer_id from ledger.program_billing
           where org_id = ${ctx.orgId}::uuid and program_id = ${programId}::uuid`,
    )
  ).rows;
  const keepsSaved =
    !input.active &&
    input.customerId !== null &&
    input.customerId.toLowerCase() === saved?.customer_id?.toLowerCase();
  if (input.customerId !== null && !keepsSaved) {
    const found = await db.execute(
      sql`select 1 from core.customers where org_id = ${ctx.orgId}::uuid and id = ${input.customerId}::uuid and deleted_at is null`,
    );
    if (found.rows.length === 0)
      throw invalid('That customer was deleted or is not in this workspace. Pick another one.', {
        customerId: 'Pick a customer.',
      });
  }
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`insert into ledger.program_billing (org_id, program_id, customer_id, cadence, weekday, active)
          values (${ctx.orgId}::uuid, ${programId}::uuid, ${input.customerId}, ${input.cadence}, ${input.weekday}, ${input.active})
          on conflict (org_id, program_id) do update set customer_id = excluded.customer_id, cadence = excluded.cadence, weekday = excluded.weekday,
                 active = excluded.active, updated_at = now()`,
    );
    await logActivity(tx, ctx, {
      verb: 'program_billing.saved',
      entityType: 'program',
      entityId: programId,
      after: { ...input },
    });
  });
});

interface DraftPlan {
  readonly lines: InvoiceLineInput[];
  readonly sources: {
    readonly type: 'program_output' | 'program_fee';
    readonly ref: string;
    readonly lineRef: string;
  }[];
  readonly totalCents: bigint;
}

const centsToPrice = (cents: bigint): string => {
  const negative = cents < BigInt(0);
  const abs = negative ? -cents : cents;
  return `${negative ? '-' : ''}${(abs / BigInt(100)).toString()}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
};

const scaledToText = (value: bigint, scale: number): string => {
  const base = pow10(scale);
  const whole = value / base;
  const part = (value % base).toString().padStart(scale, '0').replace(/0+$/, '');
  return part ? `${whole.toString()}.${part}` : whole.toString();
};

/** A line at quantity times price when that matches the stored cents, else one line of the cents. */
function moneyLine(
  quantity: string | null,
  unitPrice: string | null,
  cents: bigint,
): { quantity: string; unitPrice: string } {
  if (quantity !== null && unitPrice !== null) {
    try {
      if (mulQuantityPrice(quantity, unitPrice) === cents) return { quantity, unitPrice };
    } catch {
      // A quantity or price Ledger cannot hold falls back to one line of the stored cents.
    }
  }
  return { quantity: '1', unitPrice: centsToPrice(cents) };
}

function planLines(
  program: BillableProgram,
  range: PeriodRange,
  outputs: readonly ProgramOutputRow[],
  fees: readonly ProgramFeeRow[],
  accountId: string | null,
  serviceDate: string,
): DraftPlan {
  const groups = new Map<
    string,
    { name: string; variant: string; price: string; qty: bigint; cents: bigint; rows: string[] }
  >();
  for (const row of outputs) {
    const variant = row.variantId ?? 'none';
    const key = `${variant}|${row.unitPrice}`;
    const group = groups.get(key) ?? {
      name: row.variantName,
      variant,
      price: row.unitPrice,
      qty: BigInt(0),
      cents: BigInt(0),
      rows: [],
    };
    groups.set(key, {
      ...group,
      qty: group.qty + toScaled(row.qty, QTY_SCALE),
      cents: group.cents + BigInt(row.revenueCents),
      rows: [...group.rows, row.id],
    });
  }
  const lines: InvoiceLineInput[] = [];
  const sources: DraftPlan['sources'] = [];
  let totalCents = BigInt(0);
  for (const group of groups.values()) {
    const lineRef = `pmv:${program.id}:${group.variant}:${range.period}:${group.price}`;
    const qtyText = scaledToText(group.qty, QTY_SCALE);
    const money = moneyLine(qtyText, group.price, group.cents);
    lines.push({
      itemId: null,
      description: `${program.name}: ${group.name}, ${qtyText} units, ${range.label}`.slice(0, 1000),
      ...money,
      accountId,
      taxRateId: null,
      serviceDate,
      sourceRef: lineRef,
      pulseJobId: program.billsToJobId,
      amountFromSource: true,
    });
    for (const id of group.rows) sources.push({ type: 'program_output', ref: `pmo:${id}`, lineRef });
    totalCents += group.cents;
  }
  for (const fee of fees) {
    const cents = BigInt(fee.cents);
    lines.push({
      itemId: null,
      description: `${program.name}: ${fee.label}`.slice(0, 1000),
      ...moneyLine(fee.quantity, fee.unitPrice, cents),
      accountId,
      taxRateId: null,
      serviceDate: fee.chargeDate > serviceDate ? serviceDate : fee.chargeDate,
      sourceRef: fee.ref,
      pulseJobId: program.billsToJobId,
      amountFromSource: true,
    });
    sources.push({ type: 'program_fee', ref: fee.ref, lineRef: fee.ref });
    totalCents += cents;
  }
  return { lines, sources, totalCents };
}

/** Refs of these program rows that a live invoice already has. */
async function alreadyBilled(ctx: DomainContext, refs: readonly string[]): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  const rows = await db.execute<{ source_ref: string }>(
    sql`select source_ref from ledger.invoice_sources
         where org_id = ${ctx.orgId}::uuid and active and source_type in ('program_output', 'program_fee')
           and source_ref in (${sql.join(
             refs.map((ref) => sql`${ref}`),
             sql`, `,
           )})`,
  );
  return new Set(rows.rows.map((row) => row.source_ref));
}

export interface ProgramPeriodPreview {
  readonly program: { readonly id: string; readonly key: string; readonly name: string };
  readonly range: PeriodRange;
  readonly customerId: string | null;
  readonly lines: readonly { readonly description: string; readonly cents: string }[];
  readonly totalCents: string;
  readonly alreadyInvoiced: number;
  /** A minimum top up held back until the program month is closed. */
  readonly waitingForClose: boolean;
}

async function gatherPeriod(ctx: DomainContext, programId: string, period: string) {
  if (!isUuid(programId)) throw notFound('That program');
  const range = periodRange(period);
  if (!range) throw invalid('Pick a period to invoice.');
  if (!(await programsAvailable(ctx)))
    throw invalid('KitStak Projects programs are not set up for this workspace.');
  const money = await asSystem(
    'sibling read: this workspace own program output and fees for one period (the pm schema has no Ledger policy)',
    () => readProgramMoney(bridgeDb(), ctx.orgId, programId, range.from, range.to),
  );
  if (!money.available) {
    if (money.reason === 'not_found') throw notFound('That program');
    throw invalid('KitStak Projects programs are not set up for this workspace.');
  }
  const closed = new Set(money.closedMonths);
  const heldBack = money.fees.filter((fee) => fee.kind === 'minimum_top_up' && !closed.has(fee.month));
  const fees = money.fees.filter((fee) => !heldBack.includes(fee));
  const billed = await alreadyBilled(ctx, [
    ...money.outputs.map((row) => `pmo:${row.id}`),
    ...fees.map((fee) => fee.ref),
  ]);
  const [settings] = [...(await settingsFor(ctx, [programId])).values()];
  return {
    range,
    program: money.program,
    customerId: settings?.customerId ?? money.program.customerId,
    outputs: money.outputs.filter((row) => !billed.has(`pmo:${row.id}`)),
    fees: fees.filter((fee) => !billed.has(fee.ref)),
    alreadyInvoiced: billed.size,
    waitingForClose: heldBack.length > 0,
  };
}

/** What a draft for this program period would hold, without making it. */
export const previewProgramPeriod = scoped(async function previewProgramPeriod(
  ctx: DomainContext,
  programId: string,
  period: string,
): Promise<ProgramPeriodPreview> {
  await requireRight(ctx, 'invoice:write');
  const found = await gatherPeriod(ctx, programId, period);
  const plan = planLines(found.program, found.range, found.outputs, found.fees, null, found.range.to);
  return {
    program: { id: found.program.id, key: found.program.key, name: found.program.name },
    range: found.range,
    customerId: found.customerId,
    lines: plan.lines.map((line) => ({
      description: line.description,
      cents: mulQuantityPrice(line.quantity, line.unitPrice).toString(),
    })),
    totalCents: plan.totalCents.toString(),
    alreadyInvoiced: found.alreadyInvoiced,
    waitingForClose: found.waitingForClose,
  };
});

/** Drafts the invoice without a right check (the caller checked it, or the cron acts as Ledger). */
async function draftPeriod(ctx: DomainContext, programId: string, period: string): Promise<string> {
  const found = await gatherPeriod(ctx, programId, period);
  if (!found.customerId)
    throw invalid('Pick the customer this program bills first, in its billing settings.');
  if (found.outputs.length === 0 && found.fees.length === 0) {
    throw invalid(
      found.alreadyInvoiced > 0
        ? `Everything for ${found.range.label} is already on an invoice.`
        : `${found.program.name} has nothing to bill for ${found.range.label}.`,
    );
  }
  // A job tag feeds Pulse billing. Both manual and scheduled drafts need full access.
  if (found.program.billsToJobId && !(await pulseJobsAvailable(ctx, 'write')))
    throw invalid(
      'This program bills to a Pulse job. Full access to KitStak Pulse is needed to draft this invoice.',
    );
  const today = await orgToday(ctx);
  const serviceDate = found.range.to > today ? today : found.range.to;
  try {
    return await db.transaction(async (tx) => {
      const fallback = await tx.execute<{ id: string }>(
        sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'revenue' and archived_at is null order by number nulls last, name limit 1`,
      );
      const plan = planLines(
        found.program,
        found.range,
        found.outputs,
        found.fees,
        fallback.rows[0]?.id ?? null,
        serviceDate,
      );
      const doc = await prepareDocument(tx, ctx, {
        customerId: found.customerId!,
        issueDate: today,
        termsId: null,
        dueDate: null,
        poNumber: null,
        memo: `${found.program.name}, ${found.range.label}`,
        internalNote: `From program ${found.program.key}: ${plan.lines.length} ${plan.lines.length === 1 ? 'line' : 'lines'}, ${formatCents(plan.totalCents)}.`,
        lines: plan.lines,
      });
      const firstRef = [...plan.sources.map((source) => source.ref)].sort()[0] ?? 'none';
      const id = await insertDraft(tx, ctx, 'invoice', doc, {
        source: 'program',
        sourceRef: `program:${found.program.id}:${found.range.period}:${firstRef}`,
      });
      if (!id) throw invalid('A draft for this program period already exists. Open it from Invoices.');
      for (const source of plan.sources) {
        await tx.execute(
          sql`insert into ledger.invoice_sources (org_id, invoice_id, invoice_line_id, source_type, source_ref, meta)
              select ${ctx.orgId}::uuid, ${id}::uuid, (select l.id from ledger.invoice_lines l where l.org_id = ${ctx.orgId}::uuid and l.invoice_id = ${id}::uuid and l.source_ref = ${source.lineRef} limit 1),
                     ${source.type}, ${source.ref}, ${JSON.stringify({ programId: found.program.id, period: found.range.period, lineRef: source.lineRef })}::jsonb`,
        );
      }
      await tx.execute(
        sql`insert into ledger.program_billing as pb (org_id, program_id, cadence, weekday, active, last_period_start)
            values (${ctx.orgId}::uuid, ${found.program.id}::uuid, 'monthly', 1, false, ${found.range.from}::date)
            on conflict (org_id, program_id) do update
              set last_period_start = greatest(coalesce(pb.last_period_start, excluded.last_period_start), excluded.last_period_start), updated_at = now()`,
      );
      await logActivity(tx, ctx, {
        verb: 'invoice.created',
        entityType: 'invoice',
        entityId: id,
        meta: { source: 'program', program: found.program.key, period: found.range.period },
      });
      return id;
    });
  } catch (error) {
    throw asDomainError(error);
  }
}

/** "From program": drafts one invoice for a program period. Returns the draft id. */
export const draftFromProgram = scoped(async function draftFromProgram(
  ctx: DomainContext,
  programId: string,
  period: string,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  return draftPeriod(ctx, programId, period);
});

/**
 * The scheduled step: each program turned on drafts its last finished period once. A period with
 * nothing new is skipped quietly; a refusal (no customer) is counted, never thrown.
 */
export const draftDueProgramInvoices = scoped(async function draftDueProgramInvoices(
  ctx: DomainContext,
  today: string,
): Promise<{ readonly made: number; readonly failed: number }> {
  const due = await db.execute<{
    program_id: string;
    cadence: Cadence;
    weekday: number | null;
    last_period_start: string | null;
  }>(
    sql`select program_id::text, cadence, weekday, last_period_start::text from ledger.program_billing where org_id = ${ctx.orgId}::uuid and active`,
  );
  if (due.rows.length === 0 || !(await programsAvailable(ctx))) return { made: 0, failed: 0 };
  let made = 0;
  let failed = 0;
  for (const row of due.rows) {
    const finished = periodBefore(periodHolding(today, row.cadence, row.weekday ?? 1), row.cadence);
    const start = periodRange(finished)!.from;
    if (row.last_period_start && row.last_period_start >= start) continue;
    try {
      await draftPeriod(ctx, row.program_id, finished);
      made += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/nothing to bill|already on an invoice/.test(message)) {
        await db.execute(
          sql`update ledger.program_billing set last_period_start = ${start}::date, updated_at = now() where org_id = ${ctx.orgId}::uuid and program_id = ${row.program_id}::uuid`,
        );
        continue;
      }
      failed += 1;
      console.error('[ledger] program invoice draft failed', {
        orgId: ctx.orgId,
        programId: row.program_id,
        error: message,
      });
    }
  }
  return { made, failed };
});
