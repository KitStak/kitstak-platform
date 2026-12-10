/**
 * Program money for KitStak Ledger's cadence invoicing (docs/ledger/SPEC.md 9.5). Ledger drafts one
 * invoice per program period from the stored rows Projects already keeps: output snapshots
 * (`pm.build_output`, one row per build and day, priced when logged) and the program ledger
 * (`pm.program_ledger`, the fees, each with its own stable `pmf:` ref). Nothing is recomputed here,
 * so the invoice shows the cents the program overview shows.
 *
 * System read with no person checks: the caller (Ledger) gates on its own right to write invoices.
 * Never throws for a missing install; answers `{ available: false }` when the program tables are
 * not in this database.
 */
import { sql } from 'drizzle-orm';
import { isUuid, list, pmAvailability, query, type BridgeExecutor } from './executor';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface BillableProgram {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  /** The shared customer the program serves (`pm.projects.crm_customer_id`), when set. */
  readonly customerId: string | null;
  /** The Pulse job the program bills to (`core.record_links` bills_to), when linked. */
  readonly billsToJobId: string | null;
}

export interface ProgramOutputRow {
  /** The output snapshot id; Ledger keys its invoice source on it (`pmo:<id>`). */
  readonly id: string;
  readonly variantId: string | null;
  readonly variantName: string;
  readonly workDate: string;
  readonly qty: string;
  readonly unitPrice: string;
  readonly revenueCents: string;
  readonly pulseJobId: string | null;
}

export interface ProgramFeeRow {
  /** The fee's own stable ref (`pmf:...`). */
  readonly ref: string;
  readonly kind: 'per_order' | 'per_hour' | 'flat_monthly' | 'setup' | 'adjustment' | 'minimum_top_up';
  readonly label: string;
  readonly chargeDate: string;
  readonly month: string;
  readonly quantity: string | null;
  readonly unitPrice: string | null;
  readonly cents: string;
  readonly pulseJobId: string | null;
}

export type ProgramMoney =
  | { readonly available: false; readonly reason: 'not_installed' | 'bad_input' | 'not_found' }
  | {
      readonly available: true;
      readonly program: BillableProgram;
      readonly outputs: readonly ProgramOutputRow[];
      readonly fees: readonly ProgramFeeRow[];
      /** `YYYY-MM` months of the range that are closed on the program (and not reopened). */
      readonly closedMonths: readonly string[];
    };

async function hasRecordLinks(db: BridgeExecutor): Promise<boolean> {
  const [row] = await query<{ ok: boolean }>(
    db,
    sql`select to_regclass('core.record_links') is not null as ok`,
  );
  return row?.ok === true;
}

/** Live programs of an org (not templates, not archived), with their customer and bills_to job. */
export async function listBillablePrograms(
  db: BridgeExecutor,
  orgId: string,
  ids: readonly string[] | null = null,
): Promise<
  { readonly available: false } | { readonly available: true; readonly programs: readonly BillableProgram[] }
> {
  if (!isUuid(orgId)) return { available: false };
  if (!(await pmAvailability(db)).programs) return { available: false };
  const wanted = ids?.filter(isUuid) ?? null;
  if (wanted && wanted.length === 0) return { available: true, programs: [] };
  const links = await hasRecordLinks(db);
  const rows = await query<{
    id: string;
    key: string;
    name: string;
    customer_id: string | null;
    job_id: string | null;
  }>(
    db,
    sql`select p.id::text as id, p.key, p.name, p.crm_customer_id::text as customer_id,
               ${
                 links
                   ? sql`(select l.to_id from core.record_links l where l.org_id = p.org_id and l.from_type = 'pm_program' and l.from_id = p.id::text
                            and l.to_type = 'pulse_job' and l.relation = 'bills_to' order by l.created_at limit 1)`
                   : sql`null::text`
               } as job_id
          from pm.projects p
         where p.org_id = ${orgId}::uuid and p.kind = 'program' and p.is_template = false and p.deleted_at is null and p.archived_at is null
           ${wanted ? sql`and p.id::text in ${list(wanted)}` : sql``}
         order by p.name`,
  );
  return {
    available: true,
    programs: rows.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      customerId: row.customer_id,
      billsToJobId: row.job_id && isUuid(row.job_id) ? row.job_id : null,
    })),
  };
}

/**
 * The billable money of one program between `from` and `to` (inclusive dates): output snapshots of
 * live builds that bill on the program (posting other than `unbilled`) and live fee rows by charge
 * date. Each row carries the Pulse job its posting names, when it has one.
 */
export async function readProgramMoney(
  db: BridgeExecutor,
  orgId: string,
  programId: string,
  from: string,
  to: string,
): Promise<ProgramMoney> {
  if (!isUuid(orgId) || !isUuid(programId) || !ISO_DATE.test(from) || !ISO_DATE.test(to) || to < from)
    return { available: false, reason: 'bad_input' };
  const programs = await listBillablePrograms(db, orgId, [programId]);
  if (!programs.available) return { available: false, reason: 'not_installed' };
  const program = programs.programs[0];
  if (!program) return { available: false, reason: 'not_found' };
  const [outputs, fees, closes] = await Promise.all([
    query<{
      id: string;
      variant_id: string | null;
      variant_name: string | null;
      work_date: string;
      qty: string;
      unit_price: string;
      revenue_cents: string;
      pulse_job_id: string | null;
    }>(
      db,
      sql`select o.id::text as id, o.variant_id::text as variant_id, v.name as variant_name, to_char(o.work_date, 'YYYY-MM-DD') as work_date,
                 o.qty::text as qty, o.unit_price::text as unit_price, o.revenue_cents::text as revenue_cents, o.pulse_job_id::text as pulse_job_id
            from pm.build_output o
            join pm.tasks t on t.id = o.build_id and t.deleted_at is null
            left join pm.program_variants v on v.id = o.variant_id
           where o.org_id = ${orgId}::uuid and o.program_id = ${programId}::uuid and o.deleted_at is null and o.posting <> 'unbilled'
             and o.work_date between ${from}::date and ${to}::date and o.revenue_cents <> 0
           order by v.name nulls last, o.unit_price, o.work_date, o.id`,
    ),
    query<{
      ref: string;
      kind: ProgramFeeRow['kind'];
      label: string;
      charge_date: string;
      month: string;
      quantity: string | null;
      unit_price: string | null;
      cents: string;
      pulse_job_id: string | null;
    }>(
      db,
      sql`select l.ref, l.kind, l.label, to_char(l.charge_date, 'YYYY-MM-DD') as charge_date, to_char(l.month, 'YYYY-MM') as month,
                 l.quantity::text as quantity, l.unit_price::text as unit_price, l.cents::text as cents, l.pulse_job_id::text as pulse_job_id
            from pm.program_ledger l
           where l.org_id = ${orgId}::uuid and l.program_id = ${programId}::uuid and l.deleted_at is null
             and l.charge_date between ${from}::date and ${to}::date and l.cents <> 0
           order by l.charge_date, l.kind, l.ref`,
    ),
    query<{ month: string }>(
      db,
      sql`select distinct to_char(c.month, 'YYYY-MM') as month from pm.program_closes c
           where c.org_id = ${orgId}::uuid and c.program_id = ${programId}::uuid and c.reopened_at is null
             and c.month between date_trunc('month', ${from}::date)::date and ${to}::date`,
    ),
  ]);
  return {
    available: true,
    program,
    outputs: outputs.map((row) => ({
      id: row.id,
      variantId: row.variant_id,
      variantName: row.variant_name ?? 'Units',
      workDate: row.work_date,
      qty: row.qty,
      unitPrice: row.unit_price,
      revenueCents: row.revenue_cents,
      pulseJobId: row.pulse_job_id,
    })),
    fees: fees.map((row) => ({
      ref: row.ref,
      kind: row.kind,
      label: row.label,
      chargeDate: row.charge_date,
      month: row.month,
      quantity: row.quantity,
      unitPrice: row.unit_price,
      cents: row.cents,
      pulseJobId: row.pulse_job_id,
    })),
    closedMonths: closes.map((row) => row.month),
  };
}
