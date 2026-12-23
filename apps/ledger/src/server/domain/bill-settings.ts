/**
 * The settings behind approving bills (docs/ledger/SPEC.md 3.3, 4.7, 5.2, 6 Settings "Approvals"):
 *   - Settings, Approvals: separate approval, auto approve below an amount, the write off limit, the
 *     price tolerance of the receipt match and the agency hours tolerance (`settings:manage`);
 *   - People and roles: the per person "approves bills" switch for a bookkeeper (`roles:manage`);
 *   - a vendor's bill settings: the default approver and "auto approve their bills" (`bill:enter`
 *     for the approver, `settings:manage` to trust a vendor with auto approval).
 */
import 'server-only';
import { replaceAppTemplate, roleEditorFailure, usesCoreRoles } from '@kitstak/db/member-roles';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { approvalRuleWords } from '@/lib/calc/bills';
import { inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { parseMileRate } from '@/lib/calc/mileage';
import { mayLedger, ledgerAccessFor, requireRight } from './access';
import { logActivity } from './activity';
import { approverCount, approverOptions, billSettings } from './bill-core';
import { actorUserId, isUuid, type DomainContext } from './_shared';

export interface ApprovalSettings {
  readonly separateApproval: boolean;
  readonly autoApproveBelowCents: string | null;
  readonly writeOffLimitCents: string;
  readonly priceToleranceBp: number;
  readonly agencyHoursTolerance: string;
  /** An expense of this much or more needs a receipt to be submitted (SPEC 4.8). */
  readonly receiptLimitCents: string;
  /** What the shop pays a person per mile driven for work, like "0.7000". */
  readonly mileageRate: string;
  readonly approverCount: number;
  readonly approvers: readonly { readonly userId: string; readonly name: string }[];
  readonly ruleWords: string;
  readonly autoApproveVendors: readonly { readonly id: string; readonly name: string }[];
}

export const approvalSettings = scoped(async function approvalSettings(
  ctx: DomainContext,
): Promise<ApprovalSettings> {
  const access = await ledgerAccessFor(ctx);
  if (!mayLedger(ctx, access, 'ap:read') && !mayLedger(ctx, access, 'settings:manage'))
    throw forbidden("Your Ledger role doesn't include this.");
  const [settings, limit, count, approvers, vendors] = await Promise.all([
    billSettings(db, ctx),
    db.execute<{ limit: string; receipt: string; mileage: string }>(
      sql`select write_off_limit_cents::text as limit, receipt_required_above_cents::text as receipt, mileage_rate::text as mileage from ledger.settings where org_id = ${ctx.orgId}::uuid`,
    ),
    approverCount(ctx),
    approverOptions(ctx),
    db.execute<{ id: string; name: string }>(
      sql`select v.id, v.name from ledger.vendor_profiles p join core.vendors v on v.id = p.vendor_id where p.org_id = ${ctx.orgId}::uuid and p.auto_approve and v.archived_at is null order by lower(v.name)`,
    ),
  ]);
  return {
    separateApproval: settings.separateApproval,
    autoApproveBelowCents:
      settings.autoApproveBelowCents === null ? null : settings.autoApproveBelowCents.toString(),
    writeOffLimitCents: limit.rows[0]?.limit ?? '50000',
    priceToleranceBp: settings.priceToleranceBp,
    agencyHoursTolerance: settings.agencyHoursTolerance,
    receiptLimitCents: limit.rows[0]?.receipt ?? '2500',
    mileageRate: limit.rows[0]?.mileage ?? '0.7000',
    approverCount: count,
    approvers,
    ruleWords: approvalRuleWords({ separateApproval: settings.separateApproval, approverCount: count }),
    autoApproveVendors: vendors.rows,
  };
});

export interface ApprovalSettingsInput {
  readonly separateApproval: boolean;
  readonly autoApproveBelowCents: Cents | null;
  readonly writeOffLimitCents: Cents;
  readonly priceToleranceBp: number;
  readonly agencyHoursTolerance: string;
  /** Left out: unchanged. */
  readonly receiptLimitCents?: Cents;
  /** Typed rate per mile, like "0.70". Left out: unchanged. */
  readonly mileageRate?: string;
}

export const saveApprovalSettings = scoped(async function saveApprovalSettings(
  ctx: DomainContext,
  input: ApprovalSettingsInput,
): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  if (
    input.autoApproveBelowCents !== null &&
    (input.autoApproveBelowCents <= ZERO || !inCentsBounds(input.autoApproveBelowCents))
  )
    throw invalid('Type an amount above zero, or leave it empty to turn auto approval off.', {
      autoApproveBelow: 'Above zero.',
    });
  if (input.writeOffLimitCents < ZERO || !inCentsBounds(input.writeOffLimitCents))
    throw invalid('Type a write off limit of zero or more.', { writeOffLimit: 'Zero or more.' });
  if (
    !Number.isInteger(input.priceToleranceBp) ||
    input.priceToleranceBp < 0 ||
    input.priceToleranceBp > 5000
  )
    throw invalid('Pick a price tolerance from 0% to 50%.', { priceTolerance: '0 to 50.' });
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(input.agencyHoursTolerance))
    throw invalid('Type the hours tolerance, like 0.50.', { agencyHoursTolerance: 'Like 0.50.' });
  if (
    input.receiptLimitCents !== undefined &&
    (input.receiptLimitCents < ZERO || !inCentsBounds(input.receiptLimitCents))
  )
    throw invalid('Type the receipt amount, like 25.00. Zero means every expense needs a receipt.', {
      receiptLimit: 'Zero or more.',
    });
  const mileageRate = input.mileageRate === undefined ? null : parseMileRate(input.mileageRate);
  if (input.mileageRate !== undefined && mileageRate === null)
    throw invalid('Type the rate per mile, like 0.70. It can be up to $10.', { mileageRate: 'Like 0.70.' });
  await db.transaction(async (tx) => {
    const before = await billSettings(tx, ctx);
    await tx.execute(
      sql`update ledger.settings set separate_approval = ${input.separateApproval}, auto_approve_below_cents = ${input.autoApproveBelowCents === null ? null : input.autoApproveBelowCents.toString()}::bigint,
                 write_off_limit_cents = ${input.writeOffLimitCents.toString()}::bigint, price_tolerance_bp = ${input.priceToleranceBp},
                 agency_hours_tolerance = ${input.agencyHoursTolerance}::numeric,
                 receipt_required_above_cents = coalesce(${input.receiptLimitCents === undefined ? null : input.receiptLimitCents.toString()}::bigint, receipt_required_above_cents),
                 mileage_rate = coalesce(${mileageRate}::numeric, mileage_rate), version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'settings.approvals_changed',
      entityType: 'settings',
      before: {
        separateApproval: before.separateApproval,
        autoApproveBelowCents: before.autoApproveBelowCents?.toString() ?? null,
        priceToleranceBp: before.priceToleranceBp,
      },
      after: {
        separateApproval: input.separateApproval,
        autoApproveBelowCents: input.autoApproveBelowCents?.toString() ?? null,
        priceToleranceBp: input.priceToleranceBp,
        writeOffLimitCents: input.writeOffLimitCents.toString(),
        ...(mileageRate ? { mileageRate } : {}),
      },
    });
  });
});

/** The bookkeeper switch: this bookkeeper may approve bills too (SPEC 3.3 "per person switch"). */
export const setCanApproveBills = scoped(async function setCanApproveBills(
  ctx: DomainContext,
  userId: string,
  on: boolean,
): Promise<void> {
  await requireRight(ctx, 'roles:manage');
  if (!isUuid(userId)) throw notFound('That person');
  await db.transaction(async (tx) => {
    if (usesCoreRoles('ledger')) {
      await replaceAppTemplate(tx, ctx, 'ledger', userId, 'bookkeeper', {
        canApproveBills: on,
        addOnOnly: true,
      }).catch(roleEditorFailure(forbidden));
      // A bookkeeper assigned directly in Core may have no legacy row yet.
      await tx.execute(sql`insert into ledger.member_roles (org_id, user_id, role, can_approve_bills, updated_by)
        values (${ctx.orgId}::uuid, ${userId}::uuid, 'bookkeeper', ${on}, ${actorUserId(ctx)}::uuid)
        on conflict (org_id, user_id) do update set "role" = excluded.role,
          can_approve_bills = excluded.can_approve_bills, updated_by = excluded.updated_by, updated_at = now()`);
    } else {
      const changed = await tx.execute(sql`update ledger.member_roles
        set can_approve_bills = ${on}, updated_by = ${actorUserId(ctx)}::uuid, updated_at = now()
        where org_id = ${ctx.orgId}::uuid and user_id = ${userId}::uuid and role = 'bookkeeper'
        returning id`);
      if (!changed.rows.length)
        throw conflict('The switch is for bookkeepers. Owners, admins and approvers approve bills already.');
    }
    await logActivity(tx, ctx, {
      verb: 'role.approve_bills_changed',
      entityType: 'member',
      entityId: userId,
      after: { canApproveBills: on },
    });
  });
});

/** A vendor's bill settings: who approves their bills, and whether small bills approve on entry. */
export const saveVendorBillSettings = scoped(async function saveVendorBillSettings(
  ctx: DomainContext,
  vendorId: string,
  input: { readonly defaultApproverId: string | null; readonly autoApprove: boolean },
): Promise<void> {
  const access = await requireRight(ctx, 'bill:enter');
  if (!isUuid(vendorId)) throw notFound('That vendor');
  if (input.defaultApproverId !== null && !isUuid(input.defaultApproverId))
    throw invalid('Pick the approver again.', { defaultApproverId: 'Pick again.' });
  await db.transaction(async (tx) => {
    const vendor = await tx.execute<{ name: string; auto: boolean | null }>(
      sql`select v.name, p.auto_approve as auto from core.vendors v left join ledger.vendor_profiles p on p.org_id = v.org_id and p.vendor_id = v.id where v.org_id = ${ctx.orgId}::uuid and v.id = ${vendorId}::uuid and v.deleted_at is null`,
    );
    const row = vendor.rows[0];
    if (!row) throw notFound('That vendor');
    if (input.autoApprove !== Boolean(row.auto) && !mayLedger(ctx, access, 'settings:manage'))
      throw forbidden('Only an owner or admin decides which vendors are trusted for auto approval.');
    if (input.defaultApproverId) {
      const approvers = await approverOptions(ctx);
      if (!approvers.some((person) => person.userId === input.defaultApproverId))
        throw invalid('That person cannot approve bills.', { defaultApproverId: 'Cannot approve bills.' });
    }
    await tx.execute(
      sql`insert into ledger.vendor_profiles (org_id, vendor_id, default_approver_id, auto_approve) values (${ctx.orgId}::uuid, ${vendorId}::uuid, ${input.defaultApproverId}::uuid, ${input.autoApprove})
          on conflict (org_id, vendor_id) do update set default_approver_id = excluded.default_approver_id, auto_approve = excluded.auto_approve, version = ledger.vendor_profiles.version + 1, updated_at = now()`,
    );
    await logActivity(tx, ctx, {
      verb: 'vendor.bill_settings_changed',
      entityType: 'vendor',
      entityId: vendorId,
      after: { defaultApproverId: input.defaultApproverId, autoApprove: input.autoApprove },
    });
  });
});

/** A vendor's bill settings for its page. */
export const vendorBillSettings = scoped(async function vendorBillSettings(
  ctx: DomainContext,
  vendorId: string,
): Promise<{
  readonly defaultApproverId: string | null;
  readonly autoApprove: boolean;
  readonly approvers: readonly { readonly userId: string; readonly name: string }[];
  readonly autoApproveBelowCents: string | null;
}> {
  await requireRight(ctx, 'ap:read');
  const [row, approvers, settings] = await Promise.all([
    db.execute<{ approver: string | null; auto: boolean | null }>(
      sql`select default_approver_id as approver, auto_approve as auto from ledger.vendor_profiles where org_id = ${ctx.orgId}::uuid and vendor_id = ${vendorId}::uuid`,
    ),
    approverOptions(ctx),
    billSettings(db, ctx),
  ]);
  return {
    defaultApproverId: row.rows[0]?.approver ?? null,
    autoApprove: Boolean(row.rows[0]?.auto),
    approvers,
    autoApproveBelowCents:
      settings.autoApproveBelowCents === null ? null : settings.autoApproveBelowCents.toString(),
  };
});
