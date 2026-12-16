/**
 * Earning codes for the payroll provider files (`/time/export`, round 2 review): the code each provider
 * should see for regular, overtime and double time hours and for each paid time off type, plus the ids a
 * provider file needs (ADP company code and batch id, Paychex client id). Stored as one object on
 * `crew.settings.payroll_codes` (0010). Read and saved by `export:payroll` (payroll, admin, owner).
 */
import 'server-only';
import { asc, and, eq } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { settings, timeOffTypes } from '@/server/db/schema';
import {
  cleanCode,
  codesFor,
  PROVIDER_LAYOUTS,
  readSavedCodes,
  type PayrollCodes,
  type ProviderLayout,
  type SavedPayrollCodes,
} from '@/lib/time/provider-files';
import { inTx, type DomainContext } from './_shared';
import { accessDenied, requireCrew } from './access';
import { logActivity } from './activity';
import { loadSettings } from './settings';

export interface PayrollCodesDto {
  readonly saved: SavedPayrollCodes;
  /** Paid time off types, in the order the files list them. */
  readonly timeOffTypes: readonly { readonly code: string; readonly name: string }[];
  /** What each provider file would use today (saved codes, else the provider's usual names). */
  readonly effective: Readonly<Record<ProviderLayout, PayrollCodes>>;
}

async function paidTypes(orgId: string): Promise<{ code: string; name: string }[]> {
  const rows = await db
    .select({ code: timeOffTypes.code, name: timeOffTypes.name })
    .from(timeOffTypes)
    .where(and(eq(timeOffTypes.orgId, orgId), eq(timeOffTypes.paid, true)))
    .orderBy(asc(timeOffTypes.position), asc(timeOffTypes.code));
  return [...new Map(rows.map((row) => [row.code, row])).values()];
}

function dto(saved: SavedPayrollCodes, types: readonly { code: string; name: string }[]): PayrollCodesDto {
  const codes = types.map((type) => type.code);
  const effective = Object.fromEntries(
    PROVIDER_LAYOUTS.map((layout) => [layout, codesFor(layout, saved, codes)]),
  ) as Record<ProviderLayout, PayrollCodes>;
  return { saved, timeOffTypes: types, effective };
}

export const readPayrollCodes = scoped(async function readPayrollCodes(
  ctx: DomainContext,
): Promise<PayrollCodesDto> {
  const access = await requireCrew(ctx, 'export:payroll');
  if (access.siteIds) throw accessDenied(access.role);
  const row = await loadSettings(ctx.orgId);
  return dto(readSavedCodes(row.payrollCodes), await paidTypes(ctx.orgId));
});

export interface PayrollCodesInput {
  readonly regular?: string | null;
  readonly overtime?: string | null;
  readonly doubleTime?: string | null;
  readonly timeOff?: Readonly<Record<string, string | null>>;
  readonly adpCompanyCode?: string | null;
  readonly adpBatchId?: string | null;
  readonly paychexClientId?: string | null;
}

/** Saves the codes. A blank field goes back to the provider default. Time off codes are kept only for paid types. */
export const savePayrollCodes = scoped(async function savePayrollCodes(
  ctx: DomainContext,
  input: PayrollCodesInput,
): Promise<PayrollCodesDto> {
  const access = await requireCrew(ctx, 'export:payroll');
  if (access.siteIds) throw accessDenied(access.role);
  const types = await paidTypes(ctx.orgId);
  const timeOff: Record<string, string> = {};
  for (const type of types) {
    const value = cleanCode(input.timeOff?.[type.code]);
    if (value) timeOff[type.code] = value;
  }
  const next: SavedPayrollCodes = {
    regular: cleanCode(input.regular),
    overtime: cleanCode(input.overtime),
    doubleTime: cleanCode(input.doubleTime),
    timeOff,
    adpCompanyCode: cleanCode(input.adpCompanyCode),
    adpBatchId: cleanCode(input.adpBatchId),
    paychexClientId: cleanCode(input.paychexClientId),
  };
  return inTx(async (tx) => {
    const before = await loadSettings(ctx.orgId, tx);
    await tx
      .update(settings)
      .set({ payrollCodes: { ...next }, updatedAt: new Date() })
      .where(eq(settings.orgId, ctx.orgId));
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'settings',
      before: { payrollCodes: before.payrollCodes },
      after: { payrollCodes: next },
    });
    return dto(next, types);
  });
});
