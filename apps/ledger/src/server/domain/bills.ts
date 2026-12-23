/**
 * Vendor bills and vendor credits, entered (docs/ledger/SPEC.md 4.7.1, 5.4). A bill gets its number
 * when it is entered (BILL-1043, or VC-1001 for a credit), so everyone can name it while it waits for
 * approval. A draft posts nothing and counts for nothing; it saves with its version, deletes softly,
 * and keeps the photo or PDF of the paper bill (`ledger.attachments`, entity `bill`).
 *
 * On every save:
 *   - duplicates: one live bill per vendor and vendor reference (database key, refused in words);
 *     without a reference, a bill with the same vendor, amount and date asks "This looks like
 *     BILL-1043 from Nov 3. Add it anyway?" (a CONFLICT with `fields.duplicate`, then
 *     `allowDuplicate`);
 *   - a line only points at a purchase order line of the workspace's own warehouse, with the
 *     warehouse's code (F-128, `ownPoLinks`), and only at a Pulse job of its own;
 *   - the receipt match against WMS purchase order lines (4.7.2) is stored on `checks.receipt`;
 *   - the auto approve rule (4.7.1) approves a bill on entry when it is under
 *     `settings.auto_approve_below_cents` and the vendor is marked auto approve.
 *
 * Approval, sending back, voiding, scheduling and vendor credits are in bill-approval.ts.
 */
import { cutText } from '@kitstak/contracts/cut-text';
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { DomainError, conflict, invalid } from '@/server/errors';
import { autoApproves, billLineAmount, type BillKind } from '@/lib/calc/bills';
import { receiptCheck } from '@/lib/calc/bill-checks';
import { dueDateFor, type TermsRule } from '@/lib/calc/terms';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import type { TermsKind } from '@/lib/ledger-enums';
import { inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { billSettings, lockBill } from './bill-core';
import { approveInTx, requestApprovalInTx } from './bill-approval';
import { nextNumber } from './numbering';
import { asDomainError } from './posting';
import { orgSiblingLevel } from '@/server/entitlements';
import { pulseJobLabels, pulseJobsAvailable } from './pulse-jobs';
import { poLineFacts, type PoLineFacts } from './wms-purchase-orders';
import { wmsWarehouseState } from './wms-warehouse-state';
import { actorUserId, assertSingleLines, isUuid, pgError, textOrNull, type DomainContext } from './_shared';

export const MAX_BILL_LINES = 300;

export interface BillLineInput {
  readonly description: string;
  readonly accountId: string;
  /** Decimal text, or null when the amount is typed. */
  readonly quantity: string | null;
  readonly unitPrice: string | null;
  readonly amountCents: Cents | null;
  readonly unitLabel?: string | null;
  /** A client tag: the line counts as cost for that client (Pulse, 9.4). */
  readonly customerId?: string | null;
  readonly pulseJobId?: string | null;
  /** A WMS purchase order line, for the receipt match. Only one of the workspace's own warehouse (F-128). */
  readonly wmsPoLineId?: string | null;
  /** Not trusted: the saved code is the warehouse's (or, for a link the bill already had, the stored one). */
  readonly wmsPoCode?: string | null;
}

export interface BillInput {
  readonly kind: BillKind;
  readonly vendorId: string;
  readonly vendorRef: string | null;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly termsId: string | null;
  readonly memo: string | null;
  readonly agencyWeekStart?: string | null;
  readonly billedHours?: string | null;
  readonly lines: readonly BillLineInput[];
  /** Files uploaded on the new bill screen before the bill existed (theirs, not linked yet). */
  readonly attachmentIds?: readonly string[];
}

export interface SaveOptions {
  /** Saved anyway after "This looks like BILL-1043 from Nov 3. Add it anyway?". */
  readonly allowDuplicate?: boolean;
  /** Send for approval right after saving, to this person (or the vendor's default approver). */
  readonly submit?: { readonly approverId: string | null } | null;
  readonly isSample?: boolean;
  /** Where a bill came from (`source`), for imports and the seed. */
  readonly source?: 'manual' | 'csv' | 'sample' | 'wms' | 'crew' | 'recurring';
  /** The row key of an import (`bills.csv` bill_ref) and its batch. */
  readonly sourceRef?: string | null;
  readonly importBatchId?: string | null;
  /** Stay a draft: no auto approval on entry (imports make drafts, SPEC 7). */
  readonly draftOnly?: boolean;
}

export interface SavedBill {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly autoApproved: boolean;
}

interface PreparedLine {
  readonly description: string;
  readonly accountId: string;
  readonly quantity: string | null;
  readonly unitPrice: string | null;
  readonly unitLabel: string | null;
  readonly amountCents: Cents;
  readonly customerId: string | null;
  readonly pulseJobId: string | null;
  readonly wmsPoLineId: string | null;
  readonly wmsPoCode: string | null;
}

interface Prepared {
  readonly vendorId: string;
  readonly vendorName: string;
  readonly vendorAutoApprove: boolean;
  readonly defaultApproverId: string | null;
  readonly vendorRef: string | null;
  readonly billDate: string;
  readonly dueDate: string;
  readonly termsId: string | null;
  readonly memo: string | null;
  readonly agencyWeekStart: string | null;
  readonly billedHours: string | null;
  readonly totalCents: Cents;
  readonly lines: readonly PreparedLine[];
}

const LINE_ACCOUNT_SUBTYPES_REFUSED = ['bank', 'card', 'undeposited', 'receivable', 'payable'];

async function prepare(
  tx: Transaction,
  ctx: DomainContext,
  input: BillInput,
  billId: string | null = null,
): Promise<Prepared> {
  if (!isUuid(input.vendorId))
    throw invalid('Pick the vendor who sent the bill.', { vendorId: 'Pick a vendor.' });
  if (!isIsoDate(input.billDate)) throw invalid('Pick the date on the bill.', { billDate: 'Pick a date.' });
  if (input.dueDate !== null && !isIsoDate(input.dueDate))
    throw invalid('Pick the due date again.', { dueDate: 'Pick a date.' });
  if (input.dueDate !== null && input.dueDate < input.billDate)
    throw invalid('The due date is before the bill date.', { dueDate: 'On or after the bill date.' });
  assertSingleLines({ vendorRef: input.vendorRef });
  if (input.lines.length === 0)
    throw invalid('Add at least one line: what the bill is for and how much.', { lines: 'Add a line.' });
  if (input.lines.length > MAX_BILL_LINES) throw invalid(`A bill has ${MAX_BILL_LINES} lines at most.`);
  const vendor = await tx.execute<{
    name: string;
    archived: boolean;
    terms_id: string | null;
    auto: boolean | null;
    approver: string | null;
  }>(
    sql`select v.name, v.archived_at is not null as archived, p.terms_id, p.auto_approve as auto, p.default_approver_id as approver
          from core.vendors v left join ledger.vendor_profiles p on p.org_id = v.org_id and p.vendor_id = v.id
         where v.org_id = ${ctx.orgId}::uuid and v.id = ${input.vendorId}::uuid and v.deleted_at is null`,
  );
  const vendorRow = vendor.rows[0];
  if (!vendorRow) throw invalid('That vendor is not in this workspace.', { vendorId: 'Pick a vendor.' });
  if (vendorRow.archived)
    throw invalid(`${vendorRow.name} is archived. Bring the vendor back first.`, { vendorId: 'Archived.' });

  const termsId = input.termsId ?? vendorRow.terms_id;
  let terms: (TermsRule & { id: string }) | null = null;
  if (termsId) {
    if (!isUuid(termsId)) throw invalid('Pick the terms again.', { termsId: 'Pick the terms again.' });
    const found = await tx.execute<{
      id: string;
      kind: TermsKind;
      days: number | null;
      day_of_month: number | null;
    }>(
      sql`select id, kind, days, day_of_month from ledger.terms where org_id = ${ctx.orgId}::uuid and id = ${termsId}::uuid`,
    );
    const row = found.rows[0];
    if (!row) throw invalid('Those terms are not in this workspace.', { termsId: 'Pick the terms again.' });
    terms = { id: row.id, kind: row.kind, days: row.days, dayOfMonth: row.day_of_month };
  }

  const accountIds = [...new Set(input.lines.map((line) => line.accountId))];
  if (accountIds.some((id) => !isUuid(id)))
    throw invalid('Pick an account for every line.', { lines: 'Pick an account for every line.' });
  const accountRows = await tx.execute<{ id: string; subtype: string; type: string; archived: boolean }>(
    sql`select id, subtype, type, archived_at is not null as archived from ledger.accounts where org_id = ${ctx.orgId}::uuid and id in (${sql.join(
      accountIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
  const accounts = new Map(accountRows.rows.map((row) => [row.id, row]));
  const customerIds = [
    ...new Set(input.lines.map((line) => line.customerId).filter((id): id is string => Boolean(id))),
  ];
  if (customerIds.some((id) => !isUuid(id)))
    throw invalid('Pick the client again.', { lines: 'Pick the client again.' });
  const customers = customerIds.length
    ? new Set(
        (
          await tx.execute<{ id: string }>(
            sql`select id from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null and id in (${sql.join(
              customerIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
        ).rows.map((row) => row.id),
      )
    : new Set<string>();
  // No screen or import sets a job on a bill line today. The rule is the expense one anyway,
  // because approving the bill feeds the job's cost in Pulse: ids in lower case, a job the bill
  // already had is kept as stored, a new one must be this workspace's own job and needs Pulse at full
  // access (CR-4).
  const jobIds = [
    ...new Set(
      input.lines.map((line) => line.pulseJobId?.toLowerCase()).filter((id): id is string => Boolean(id)),
    ),
  ];
  if (jobIds.some((id) => !isUuid(id)))
    throw invalid('Pick the job again.', { lines: 'Pick the job again.' });
  const keptJobIds =
    billId && jobIds.length
      ? new Set(
          (
            await tx.execute<{ id: string }>(
              sql`select distinct pulse_job_id::text as id from ledger.bill_lines
                   where org_id = ${ctx.orgId}::uuid and bill_id = ${billId}::uuid and pulse_job_id is not null`,
            )
          ).rows.map((row) => row.id),
        )
      : new Set<string>();
  const newJobIds = jobIds.filter((id) => !keptJobIds.has(id));
  const jobs = newJobIds.length ? await pulseJobLabels(ctx, newJobIds) : new Map<string, string>();
  const canTagNew = newJobIds.length === 0 || (await pulseJobsAvailable(ctx));

  const prepared = input.lines.map((line, index): PreparedLine => {
    const field = `lines.${index}`;
    const account = accounts.get(line.accountId);
    if (!account || account.archived)
      throw invalid('Pick an account for this line.', { [`${field}.accountId`]: 'Pick an account.' });
    if (
      LINE_ACCOUNT_SUBTYPES_REFUSED.includes(account.subtype) ||
      account.type === 'revenue' ||
      account.type === 'equity'
    )
      throw invalid(
        'A bill line goes to an expense, a cost or something you own, like equipment. Pick another account.',
        { [`${field}.accountId`]: 'Pick an expense account.' },
      );
    const amount = billLineAmount({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      amountCents: line.amountCents,
    });
    if (amount === null || !inCentsBounds(amount))
      throw invalid('Type an amount for this line, or a quantity and a price.', {
        [`${field}.amount`]: 'Type an amount.',
      });
    if (line.customerId && !customers.has(line.customerId))
      throw invalid('That client is not in this workspace.', {
        [`${field}.customerId`]: 'Pick the client again.',
      });
    const jobId = line.pulseJobId ? line.pulseJobId.toLowerCase() : null;
    if (jobId && !keptJobIds.has(jobId) && !jobs.has(jobId))
      throw invalid('That job is not in Pulse for this workspace. Pick the client instead.', {
        [`${field}.pulseJobId`]: 'Pick the job again.',
      });
    if (jobId && !keptJobIds.has(jobId) && !canTagNew)
      throw invalid(
        'KitStak Pulse is view only for this workspace, so a new job cannot be tagged. Keep the job it had, or pick the client instead.',
        { [`${field}.pulseJobId`]: 'Pick the client instead.' },
      );
    if (line.wmsPoLineId && !isUuid(line.wmsPoLineId))
      throw invalid('Pick the purchase order line again.', { [`${field}.wmsPoLineId`]: 'Pick it again.' });
    const description = line.description.trim().slice(0, 500);
    const qty = line.quantity?.trim() ? line.quantity.trim() : null;
    const price = line.unitPrice?.trim() ? line.unitPrice.trim() : null;
    return {
      description,
      accountId: line.accountId,
      quantity: qty,
      unitPrice: price,
      unitLabel: textOrNull(line.unitLabel)?.slice(0, 40) ?? null,
      amountCents: amount,
      customerId: line.customerId ?? null,
      pulseJobId: jobId,
      // Lower case, as the uuid column stores it, so a link the bill already had is recognised.
      wmsPoLineId: line.wmsPoLineId ? line.wmsPoLineId.toLowerCase() : null,
      wmsPoCode: null,
    };
  });
  const lines = await ownPoLinks(tx, ctx, prepared, billId);
  const total = lines.reduce((sum, line) => sum + line.amountCents, ZERO);
  if (total < ZERO || !inCentsBounds(total))
    throw invalid(
      'The lines add up to less than zero. A bill is money you owe; for money a vendor owes you, make a vendor credit.',
      { lines: 'Below zero.' },
    );
  const hours = textOrNull(input.billedHours ?? null);
  if (hours !== null && !/^\d{1,8}(\.\d{1,2})?$/.test(hours))
    throw invalid('Type the billed hours, like 412.00.', { billedHours: 'Like 412.00.' });
  const week = input.agencyWeekStart ?? null;
  if (week !== null && !isIsoDate(week))
    throw invalid('Pick the week again.', { agencyWeekStart: 'Pick a date.' });
  return {
    vendorId: input.vendorId,
    vendorName: vendorRow.name,
    vendorAutoApprove: Boolean(vendorRow.auto),
    defaultApproverId: vendorRow.approver,
    vendorRef: cutText(textOrNull(input.vendorRef), 80),
    billDate: input.billDate,
    dueDate: dueDateFor(terms, input.billDate, input.dueDate),
    termsId: terms?.id ?? null,
    memo: textOrNull(input.memo)?.slice(0, 2000) ?? null,
    agencyWeekStart: week,
    billedHours: hours,
    totalCents: total,
    lines,
  };
}

/**
 * F-128: a bill line points only at a purchase order line of this workspace's own warehouse, and
 * the code saved with it is the warehouse's, never the one the screen sent. A link the bill already
 * had is kept as stored, code included, so editing an old bill never breaks its lines; a new or
 * changed one is looked up in the org's own WMS schema (`poLineFacts`) and refused when it is not
 * there or the workspace has no warehouse (a locked WMS says so), or, when the warehouse could
 * not be read, with "try again" (`wmsWarehouseState`).
 */
async function ownPoLinks(
  tx: Transaction,
  ctx: DomainContext,
  lines: readonly PreparedLine[],
  billId: string | null,
): Promise<PreparedLine[]> {
  if (!lines.some((line) => line.wmsPoLineId)) return [...lines];
  const kept = new Map<string, string | null>();
  if (billId) {
    const stored = await tx.execute<{ id: string; code: string | null }>(
      sql`select distinct on (wms_po_line_id) wms_po_line_id::text as id, wms_po_code as code from ledger.bill_lines
           where org_id = ${ctx.orgId}::uuid and bill_id = ${billId}::uuid and wms_po_line_id is not null
           order by wms_po_line_id, position`,
    );
    for (const row of stored.rows) kept.set(row.id, row.code);
  }
  const fresh = [
    ...new Set(
      lines
        .map((line) => line.wmsPoLineId)
        .filter((id): id is string => typeof id === 'string' && !kept.has(id)),
    ),
  ];
  const facts = fresh.length ? await poLineFacts(ctx, fresh) : new Map<string, PoLineFacts>();
  // The reader reads null for "no warehouse" and for a failed read alike: ask which it was.
  const state = facts === null ? await wmsWarehouseState(ctx) : null;
  return lines.map((line, index) => {
    const id = line.wmsPoLineId;
    if (!id) return line;
    if (kept.has(id)) return { ...line, wmsPoCode: kept.get(id) ?? null };
    const field = `lines.${index}.wmsPoLineId`;
    if (state === 'unreadable')
      throw invalid('Ledger could not check the purchase order line in the warehouse just now. Try again.', {
        [field]: 'Could not check it. Try again.',
      });
    if (state === 'locked')
      throw invalid(
        'KitStak WMS is locked for this workspace, so this line cannot be matched to a purchase order now. Take the purchase order off the line, or save it again once WMS is open.',
        { [field]: 'WMS is locked.' },
      );
    if (facts === null)
      throw invalid(
        'This workspace has no warehouse purchase orders to match, so this line cannot point at one. Take the purchase order off the line.',
        { [field]: 'No warehouse to match.' },
      );
    const fact = facts.get(id);
    if (!fact)
      throw invalid("That purchase order line is not in this workspace's warehouse. Pick it again.", {
        [field]: 'Pick it again.',
      });
    return { ...line, wmsPoCode: fact.poCode.slice(0, 60) };
  });
}

/** Refuses a second bill with the same vendor reference, and asks about a look alike without one. */
async function checkDuplicates(
  tx: Transaction,
  ctx: DomainContext,
  kind: BillKind,
  doc: Prepared,
  selfId: string | null,
  allowDuplicate: boolean,
): Promise<void> {
  const self = selfId ? sql`and b.id <> ${selfId}::uuid` : sql``;
  if (doc.vendorRef) {
    const same = await tx.execute<{ number: string | null; bill_date: string }>(
      sql`select b.number, b.bill_date::text from ledger.bills b where b.org_id = ${ctx.orgId}::uuid and b.vendor_id = ${doc.vendorId}::uuid
            and lower(b.vendor_ref) = lower(${doc.vendorRef}) and b.deleted_at is null and b.status <> 'void' ${self} limit 1`,
    );
    const row = same.rows[0];
    if (row)
      throw conflict(
        `${doc.vendorName} already has a bill numbered ${doc.vendorRef} (${row.number ?? 'a draft'} from ${formatIsoDate(row.bill_date)}). It may be the same bill entered twice.`,
      );
    return;
  }
  if (allowDuplicate) return;
  const alike = await tx.execute<{ number: string | null; bill_date: string }>(
    sql`select b.number, b.bill_date::text from ledger.bills b where b.org_id = ${ctx.orgId}::uuid and b.vendor_id = ${doc.vendorId}::uuid and b.kind = ${kind}
          and b.total_cents = ${doc.totalCents.toString()}::bigint and b.bill_date = ${doc.billDate}::date and b.deleted_at is null and b.status <> 'void' ${self}
        order by b.created_at limit 1`,
  );
  const row = alike.rows[0];
  if (row) {
    const label = row.number ?? 'a draft';
    throw new DomainError(
      'CONFLICT',
      `This looks like ${label} from ${formatIsoDate(row.bill_date)}. Add it anyway?`,
      { duplicate: label },
    );
  }
}

/** The receipt match for the lines that point at a purchase order (4.7.2). Null when there is no WMS or no such line. */
async function receiptChecks(
  ctx: DomainContext,
  lines: readonly {
    readonly id: string;
    readonly quantity: string | null;
    readonly unitPrice: string | null;
    readonly wmsPoLineId: string | null;
    readonly wmsPoCode: string | null;
  }[],
  toleranceBp: number,
) {
  const matched = lines.filter((line) => line.wmsPoLineId);
  if (matched.length === 0) return null;
  const facts = await poLineFacts(
    ctx,
    matched.map((line) => line.wmsPoLineId!),
  );
  if (facts === null) return null;
  const check = receiptCheck(
    matched.map((line) => {
      const fact = facts.get(line.wmsPoLineId!);
      return {
        lineId: line.id,
        poCode: fact?.poCode ?? line.wmsPoCode,
        billedQty: line.quantity,
        billedUnitPrice: line.unitPrice,
        receivedQty: fact ? fact.receivedQty : null,
        poUnitCostCents: fact?.unitCostCents ?? null,
      };
    }),
    toleranceBp,
  );
  return { ...check, checkedAt: new Date().toISOString(), toleranceBp };
}

/** Writes the lines of a draft (replacing any) and stores the checks. Returns the stored lines. */
async function writeLines(tx: Transaction, ctx: DomainContext, billId: string, doc: Prepared): Promise<void> {
  await tx.execute(
    sql`delete from ledger.bill_lines where org_id = ${ctx.orgId}::uuid and bill_id = ${billId}::uuid`,
  );
  const inserted: {
    id: string;
    quantity: string | null;
    unitPrice: string | null;
    wmsPoLineId: string | null;
    wmsPoCode: string | null;
  }[] = [];
  for (const [position, line] of doc.lines.entries()) {
    const result = await tx.execute<{ id: string }>(
      sql`insert into ledger.bill_lines (org_id, bill_id, position, description, account_id, quantity, unit_price, unit_label, amount_cents, customer_id, pulse_job_id, wms_po_code, wms_po_line_id)
          values (${ctx.orgId}::uuid, ${billId}::uuid, ${position}, ${line.description}, ${line.accountId}::uuid, ${line.quantity}::numeric, ${line.unitPrice}::numeric, ${line.unitLabel},
                  ${line.amountCents.toString()}::bigint, ${line.customerId}::uuid, ${line.pulseJobId}::uuid, ${line.wmsPoCode}, ${line.wmsPoLineId}::uuid)
          returning id`,
    );
    inserted.push({
      id: result.rows[0]!.id,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      wmsPoLineId: line.wmsPoLineId,
      wmsPoCode: line.wmsPoCode,
    });
  }
  const settings = await billSettings(tx, ctx);
  const receipt = await receiptChecks(ctx, inserted, settings.priceToleranceBp);
  await tx.execute(
    sql`update ledger.bills set checks = case when ${receipt === null}::boolean then checks - 'receipt' else jsonb_set(checks, '{receipt}', ${JSON.stringify(receipt)}::jsonb) end
         where org_id = ${ctx.orgId}::uuid and id = ${billId}::uuid`,
  );
}

/** Links files uploaded on the new bill screen to the bill: only the uploader's, only unlinked ones. */
async function linkAttachments(
  tx: Transaction,
  ctx: DomainContext,
  billId: string,
  ids: readonly string[],
): Promise<void> {
  const wanted = ids.filter(isUuid);
  const by = actorUserId(ctx);
  if (wanted.length === 0 || !by) return;
  await tx.execute(
    sql`update ledger.attachments set entity_id = ${billId}::uuid, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and entity_type = 'bill' and entity_id is null and uploaded_by = ${by}::uuid
           and id in (${sql.join(
             wanted.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})`,
  );
}

const snapshot = (doc: Prepared) => ({
  vendor: doc.vendorName,
  vendorRef: doc.vendorRef,
  billDate: doc.billDate,
  dueDate: doc.dueDate,
  totalCents: doc.totalCents.toString(),
  lines: doc.lines.map((line) => ({
    description: line.description,
    amountCents: line.amountCents.toString(),
  })),
});

/** After a save: approve on entry under the auto approve rule, else send for approval when asked. */
async function afterSave(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  kind: BillKind,
  doc: Prepared,
  options: SaveOptions,
): Promise<{ status: string; autoApproved: boolean }> {
  const settings = await billSettings(tx, ctx);
  if (
    autoApproves({
      kind,
      totalCents: doc.totalCents,
      limitCents: settings.autoApproveBelowCents,
      vendorAutoApprove: doc.vendorAutoApprove,
    })
  ) {
    await approveInTx(tx, ctx, id, { auto: true, isSample: options.isSample });
    return { status: 'approved', autoApproved: true };
  }
  if (options.submit) {
    await requestApprovalInTx(tx, ctx, id, options.submit.approverId ?? doc.defaultApproverId);
    return { status: 'draft', autoApproved: false };
  }
  return { status: 'draft', autoApproved: false };
}

/**
 * A line matched to a new or changed purchase order needs WMS at full access (CR-4): a view only WMS
 * keeps the matches a bill already has, and nothing new is matched to it. `billId` is null for a new bill.
 */
async function assertNewPoMatchesAllowed(
  tx: Transaction,
  ctx: DomainContext,
  billId: string | null,
  lines: readonly { readonly wmsPoLineId: string | null }[],
): Promise<void> {
  // Postgres returns ids in lower case; a uuid sent in upper case is the same line.
  const wanted = [
    ...new Set(
      lines.map((line) => line.wmsPoLineId?.toLowerCase()).filter((id): id is string => Boolean(id)),
    ),
  ];
  if (wanted.length === 0) return;
  const kept = billId
    ? new Set(
        (
          await tx.execute<{ id: string }>(
            sql`select distinct wms_po_line_id::text as id from ledger.bill_lines
                 where org_id = ${ctx.orgId}::uuid and bill_id = ${billId}::uuid and wms_po_line_id is not null`,
          )
        ).rows.map((row) => row.id),
      )
    : new Set<string>();
  if (wanted.every((id) => kept.has(id))) return;
  if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.wms.purchase_orders', 'write'))) === 'full')
    return;
  throw invalid(
    'KitStak WMS is view only for this workspace, so a line cannot be matched to a new purchase order. Keep the match it had, or remove it.',
    { lines: 'Remove the new purchase order match.' },
  );
}

/** Enters a bill or a vendor credit (a draft, or approved on entry by the auto approve rule). */
export const createBill = scoped(async function createBill(
  ctx: DomainContext,
  input: BillInput,
  options: SaveOptions = {},
): Promise<SavedBill> {
  await requireRight(ctx, 'bill:enter');
  try {
    return await db.transaction((tx) => createBillInTx(tx, ctx, input, options));
  } catch (error) {
    throw friendly(error);
  }
});

/** The entry inside the caller's transaction (an import brings many bills in one). Rights are the caller's job. */
export const createBillInTx = scoped(async function createBillInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: BillInput,
  options: SaveOptions = {},
): Promise<SavedBill> {
  const kind: BillKind = input.kind === 'vendor_credit' ? 'vendor_credit' : 'bill';
  const doc = await prepare(tx, ctx, input);
  await assertNewPoMatchesAllowed(tx, ctx, null, doc.lines);
  await checkDuplicates(tx, ctx, kind, doc, null, options.allowDuplicate ?? false);
  const number = await nextNumber(tx, ctx, kind === 'bill' ? 'bill' : 'vendor_credit');
  const by = actorUserId(ctx);
  const source = options.source ?? (options.isSample ? 'sample' : 'manual');
  const result = await tx.execute<{ id: string }>(
    sql`insert into ledger.bills (org_id, kind, number, vendor_id, vendor_ref, bill_date, due_date, terms_id, status, total_cents, paid_cents, credited_cents, balance_cents,
                                  approver_id, memo, agency_week_start, billed_hours, source, source_ref, import_batch_id, is_sample, created_by, updated_by)
        values (${ctx.orgId}::uuid, ${kind}, ${number}, ${doc.vendorId}::uuid, ${doc.vendorRef}, ${doc.billDate}::date, ${doc.dueDate}::date, ${doc.termsId}::uuid, 'draft',
                ${doc.totalCents.toString()}::bigint, 0, 0, ${doc.totalCents.toString()}::bigint, ${doc.defaultApproverId}::uuid, ${doc.memo}, ${doc.agencyWeekStart}::date,
                ${doc.billedHours}::numeric, ${source}, ${options.sourceRef ?? null}, ${options.importBatchId ?? null}::uuid, ${options.isSample ?? false}, ${by}::uuid, ${by}::uuid)
        returning id`,
  );
  const id = result.rows[0]!.id;
  await writeLines(tx, ctx, id, doc);
  await linkAttachments(tx, ctx, id, input.attachmentIds ?? []);
  await logActivity(tx, ctx, {
    verb: `${kind}.created`,
    entityType: 'bill',
    entityId: id,
    after: { number, ...snapshot(doc) },
  });
  const after = options.draftOnly
    ? { status: 'draft', autoApproved: false }
    : await afterSave(tx, ctx, id, kind, doc, options);
  return { id, number, ...after };
}, 1);

/** Saves a draft bill. `version` is the version the person saw. */
export const updateBill = scoped(async function updateBill(
  ctx: DomainContext,
  id: string,
  input: BillInput,
  version: number,
  options: SaveOptions = {},
): Promise<SavedBill> {
  await requireRight(ctx, 'bill:enter');
  try {
    return await db.transaction(async (tx) => {
      const head = await lockBill(tx, ctx, id);
      if (head.status !== 'draft')
        throw conflict(
          `${head.number ?? 'This bill'} is ${head.status === 'void' ? 'void' : 'approved'}, so it cannot be changed. Void it and enter it again if it is wrong.`,
        );
      if (head.version !== version) throw conflict('Someone else changed this. Here is the new one.');
      const doc = await prepare(tx, ctx, { ...input, kind: head.kind }, id);
      await assertNewPoMatchesAllowed(tx, ctx, id, doc.lines);
      await checkDuplicates(tx, ctx, head.kind, doc, id, options.allowDuplicate ?? false);
      await tx.execute(
        sql`update ledger.bills set vendor_id = ${doc.vendorId}::uuid, vendor_ref = ${doc.vendorRef}, bill_date = ${doc.billDate}::date, due_date = ${doc.dueDate}::date,
                   terms_id = ${doc.termsId}::uuid, total_cents = ${doc.totalCents.toString()}::bigint, balance_cents = ${doc.totalCents.toString()}::bigint, memo = ${doc.memo},
                   agency_week_start = ${doc.agencyWeekStart}::date, billed_hours = ${doc.billedHours}::numeric,
                   approver_id = coalesce(approver_id, ${doc.defaultApproverId}::uuid), sent_back_note = null,
                   updated_by = ${actorUserId(ctx)}::uuid, version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await writeLines(tx, ctx, id, doc);
      await linkAttachments(tx, ctx, id, input.attachmentIds ?? []);
      await logActivity(tx, ctx, {
        verb: 'bill.edited',
        entityType: 'bill',
        entityId: id,
        before: { totalCents: head.totalCents.toString(), vendorRef: head.vendorRef },
        after: snapshot(doc),
      });
      const after = await afterSave(tx, ctx, id, head.kind, doc, options);
      return { id, number: head.number ?? '', ...after };
    });
  } catch (error) {
    throw friendly(error);
  }
});

/** Deletes a draft bill (softly: the history stays). An approved bill is voided instead. */
export const deleteBillDraft = scoped(async function deleteBillDraft(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  await db.transaction(async (tx) => {
    const head = await lockBill(tx, ctx, id);
    if (head.status !== 'draft') throw conflict(`${head.number ?? 'This bill'} is posted. Void it instead.`);
    await tx.execute(
      sql`update ledger.bills set deleted_at = now(), version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'bill.deleted',
      entityType: 'bill',
      entityId: id,
      before: { number: head.number, totalCents: head.totalCents.toString() },
    });
  });
});

/** Runs the receipt match again (the warehouse may have received more since). */
export const recheckBill = scoped(async function recheckBill(ctx: DomainContext, id: string): Promise<void> {
  await requireRight(ctx, 'bill:enter', 'bill:approve');
  await db.transaction(async (tx) => {
    await lockBill(tx, ctx, id);
    const lines = await tx.execute<{
      id: string;
      quantity: string | null;
      unit_price: string | null;
      wms_po_line_id: string | null;
      wms_po_code: string | null;
    }>(
      sql`select id, quantity::text, unit_price::text, wms_po_line_id, wms_po_code from ledger.bill_lines where org_id = ${ctx.orgId}::uuid and bill_id = ${id}::uuid order by position`,
    );
    const settings = await billSettings(tx, ctx);
    const receipt = await receiptChecks(
      ctx,
      lines.rows.map((row) => ({
        id: row.id,
        quantity: row.quantity,
        unitPrice: row.unit_price,
        wmsPoLineId: row.wms_po_line_id,
        wmsPoCode: row.wms_po_code,
      })),
      settings.priceToleranceBp,
    );
    if (receipt === null) return;
    await tx.execute(
      sql`update ledger.bills set checks = jsonb_set(checks, '{receipt}', ${JSON.stringify(receipt)}::jsonb), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
  });
});

/** A save's database error in plain words (also used when a QuickBooks bill is brought in). */
export function friendly(error: unknown): unknown {
  const { code, constraint } = pgError(error);
  if (code === '23505' && constraint === 'bills_vendor_ref_key')
    return conflict(
      'This vendor already has a bill with that reference. It may be the same bill entered twice.',
    );
  if (error instanceof DomainError) return error;
  return asDomainError(error);
}
