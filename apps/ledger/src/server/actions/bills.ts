'use server';
/**
 * Bill actions (docs/ledger/SPEC.md 4.7, 6): enter, save, send for approval, approve, send back,
 * void, schedule, vendor credits, payments and the pay run, plus the approval settings. The domain
 * checks the Ledger right of each. Amounts arrive as typed text ("1,234.50") and are parsed here.
 */
import { after } from 'next/server';
import { z } from 'zod';
import {
  createBill,
  deleteBillDraft,
  recheckBill,
  updateBill,
  type BillInput,
  type SavedBill,
} from '@/server/domain/bills';
import {
  applyVendorCredit,
  approveBill,
  removeVendorCreditApplication,
  requestApproval,
  scheduleBill,
  sendBackBill,
  voidBill,
} from '@/server/domain/bill-approval';
import {
  BILL_PAYMENT_METHODS,
  recordBillPayment,
  runPayRun,
  voidBillPayment,
  type PayRunResult,
} from '@/server/domain/bill-payments';
import { removeBillFile } from '@/server/domain/attachments';
import {
  saveApprovalSettings,
  saveVendorBillSettings,
  setCanApproveBills,
} from '@/server/domain/bill-settings';
import { searchPoLines, type PoLineOption } from '@/server/domain/wms-purchase-orders';
import { parseMoney, type Cents } from '@/lib/money';
import { notePulseLedgerChange } from '@/server/domain/pulse-jobs';
import { runAction, type ActionResult } from './_action';

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));
const decimal = z
  .string()
  .trim()
  .max(24)
  .nullable()
  .optional()
  .transform((value) => (value ? value.replace(/,/g, '') : null));

function money(
  value: string,
  path: (string | number)[],
  options: { optional?: boolean; negative?: boolean } = {},
): Cents | null {
  if (options.optional && value.trim() === '') return null;
  const cents = parseMoney(value);
  if (cents === null || (!options.negative && cents < BigInt(0)))
    throw new z.ZodError([{ code: 'custom', path, message: 'Type an amount, like 125.00.', input: value }]);
  return cents;
}

const lineSchema = z.object({
  description: z.string().trim().max(500),
  accountId: z.string().trim(),
  quantity: decimal,
  unitPrice: decimal,
  amount: z.string().trim().max(24).optional().default(''),
  unitLabel: text(40),
  customerId: z.uuid().nullable().optional(),
  wmsPoLineId: z.uuid().nullable().optional(),
  wmsPoCode: text(60),
});

const billSchema = z.object({
  kind: z.enum(['bill', 'vendor_credit']),
  vendorId: z.uuid('Pick the vendor who sent the bill.'),
  vendorRef: text(80),
  billDate: iso,
  dueDate: iso.nullable(),
  termsId: z.uuid().nullable(),
  memo: text(2000),
  agencyWeekStart: iso.nullable().optional(),
  billedHours: text(12),
  lines: z.array(lineSchema).min(1, 'Add a line.').max(300),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  allowDuplicate: z.boolean().optional(),
  submit: z.boolean().optional(),
  approverId: z.uuid().nullable().optional(),
});

function toInput(data: z.output<typeof billSchema>): BillInput {
  return {
    kind: data.kind,
    vendorId: data.vendorId,
    vendorRef: data.vendorRef,
    billDate: data.billDate,
    dueDate: data.dueDate,
    termsId: data.termsId,
    memo: data.memo,
    agencyWeekStart: data.agencyWeekStart ?? null,
    billedHours: data.billedHours,
    attachmentIds: data.attachmentIds ?? [],
    lines: data.lines.map((line, index) => {
      const hasQty = Boolean(line.quantity && line.unitPrice);
      return {
        description: line.description,
        accountId: line.accountId,
        quantity: hasQty ? line.quantity : null,
        unitPrice: hasQty ? line.unitPrice : null,
        amountCents: hasQty
          ? null
          : money(line.amount, ['lines', index, 'amount'], { optional: true, negative: true }),
        unitLabel: line.unitLabel,
        customerId: line.customerId ?? null,
        wmsPoLineId: line.wmsPoLineId ?? null,
        wmsPoCode: line.wmsPoCode,
      };
    }),
  };
}

const options = (data: z.output<typeof billSchema>) => ({
  allowDuplicate: data.allowDuplicate ?? false,
  submit: data.submit ? { approverId: data.approverId ?? null } : null,
});

export async function createBillAction(input: z.input<typeof billSchema>): Promise<ActionResult<SavedBill>> {
  return runAction(billSchema, input, (data, ctx) => createBill(ctx, toInput(data), options(data)), {
    permission: 'bill:enter',
  });
}

const updateSchema = billSchema.extend({ id: z.uuid(), version: z.number().int().min(1) });

export async function updateBillAction(
  input: z.input<typeof updateSchema>,
): Promise<ActionResult<SavedBill>> {
  return runAction(
    updateSchema,
    input,
    (data, ctx) => updateBill(ctx, data.id, toInput(data), data.version, options(data)),
    { permission: 'bill:enter' },
  );
}

export async function deleteBillAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => deleteBillDraft(ctx, data.id), {
    permission: 'bill:enter',
  });
}

export async function requestApprovalAction(input: {
  id: string;
  approverId: string | null;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), approverId: z.uuid().nullable() }),
    input,
    (data, ctx) => requestApproval(ctx, data.id, data.approverId),
    { permission: 'bill:enter' },
  );
}

export async function approveBillAction(input: {
  id: string;
}): Promise<ActionResult<{ entryNumber: string }>> {
  return runAction(
    z.object({ id: z.uuid() }),
    input,
    async (data, ctx) => {
      const done = await approveBill(ctx, data.id);
      after(() => notePulseLedgerChange(ctx, data.id));
      return done;
    },
    { permission: 'bill:approve' },
  );
}

export async function sendBackBillAction(input: { id: string; note: string }): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), note: z.string().trim().min(1, 'Say what needs to change.').max(1000) }),
    input,
    (data, ctx) => sendBackBill(ctx, data.id, data.note),
    { permission: 'bill:approve' },
  );
}

export async function voidBillAction(input: { id: string; reason: string }): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), reason: z.string().trim().min(1, 'Say why it is void.').max(500) }),
    input,
    (data, ctx) => voidBill(ctx, data.id, data.reason),
    { permission: 'bill:enter' },
  );
}

export async function scheduleBillAction(input: {
  id: string;
  payOn: string | null;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), payOn: iso.nullable() }),
    input,
    (data, ctx) => scheduleBill(ctx, data.id, data.payOn),
    { permission: 'bill:pay' },
  );
}

export async function recheckBillAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => recheckBill(ctx, data.id), {
    permission: ['bill:enter', 'bill:approve'],
  });
}

export async function applyVendorCreditAction(input: {
  creditId: string;
  billId: string;
  amount: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({
      creditId: z.uuid(),
      billId: z.uuid('Pick a bill.'),
      amount: z.string().trim().min(1, 'Type an amount.'),
    }),
    input,
    (data, ctx) => applyVendorCredit(ctx, data.creditId, data.billId, money(data.amount, ['amount'])!),
    { permission: 'bill:pay' },
  );
}

export async function removeVendorCreditAction(input: {
  applicationId: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ applicationId: z.uuid() }),
    input,
    (data, ctx) => removeVendorCreditApplication(ctx, data.applicationId),
    { permission: 'bill:pay' },
  );
}

const paymentSchema = z.object({
  vendorId: z.uuid(),
  paidOn: iso,
  accountId: z.uuid('Pick the account the money left from.'),
  method: z.enum(BILL_PAYMENT_METHODS),
  reference: text(100),
  memo: text(1000),
  applications: z
    .array(z.object({ billId: z.uuid(), amount: z.string().trim() }))
    .min(1)
    .max(200),
});

export async function recordBillPaymentAction(
  input: z.input<typeof paymentSchema>,
): Promise<ActionResult<{ id: string; number: string }>> {
  return runAction(
    paymentSchema,
    input,
    (data, ctx) =>
      recordBillPayment(ctx, {
        ...data,
        applications: data.applications.map((row, index) => ({
          billId: row.billId,
          amountCents: money(row.amount, ['applications', index, 'amount'])!,
        })),
      }),
    { permission: 'bill:pay' },
  );
}

const payRunSchema = z.object({
  paidOn: iso,
  accountId: z.uuid('Pick the account the money leaves from.'),
  method: z.enum(BILL_PAYMENT_METHODS),
  references: z.record(z.string(), z.string().trim().max(100)).optional(),
  memo: text(1000),
  items: z
    .array(z.object({ billId: z.uuid(), amount: z.string().trim() }))
    .min(1, 'Pick the bills you are paying.')
    .max(500),
});

export async function runPayRunAction(
  input: z.input<typeof payRunSchema>,
): Promise<ActionResult<PayRunResult>> {
  return runAction(
    payRunSchema,
    input,
    (data, ctx) =>
      runPayRun(ctx, {
        ...data,
        items: data.items.map((row, index) => ({
          billId: row.billId,
          amountCents: money(row.amount, ['items', index, 'amount'])!,
        })),
      }),
    { permission: 'bill:pay' },
  );
}

export async function voidBillPaymentAction(input: {
  id: string;
  reason: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), reason: z.string().trim().min(1, 'Say why it is void.').max(500) }),
    input,
    (data, ctx) => voidBillPayment(ctx, data.id, data.reason),
    { permission: 'bill:pay' },
  );
}

export async function removeBillFileAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => removeBillFile(ctx, data.id), {
    permission: 'bill:enter',
  });
}

export async function searchPoLinesAction(input: {
  q: string;
}): Promise<ActionResult<readonly PoLineOption[]>> {
  return runAction(z.object({ q: z.string().max(60) }), input, (data, ctx) => searchPoLines(ctx, data.q), {
    permission: 'bill:enter',
    revalidate: false,
  });
}

const approvalSchema = z.object({
  separateApproval: z.boolean(),
  autoApproveBelow: z.string().trim().max(24),
  writeOffLimit: z.string().trim().min(1, 'Type a limit.').max(24),
  pricePercent: z
    .string()
    .trim()
    .regex(/^\d{1,2}(\.\d{1,2})?$/, 'A percent, like 2.'),
  agencyHoursTolerance: z
    .string()
    .trim()
    .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Hours, like 0.50.'),
  receiptLimit: z.string().trim().max(24).optional(),
  mileageRate: z.string().trim().max(12).optional(),
});

export async function saveApprovalSettingsAction(
  input: z.input<typeof approvalSchema>,
): Promise<ActionResult<void>> {
  return runAction(
    approvalSchema,
    input,
    (data, ctx) =>
      saveApprovalSettings(ctx, {
        separateApproval: data.separateApproval,
        autoApproveBelowCents: money(data.autoApproveBelow, ['autoApproveBelow'], { optional: true }),
        writeOffLimitCents: money(data.writeOffLimit, ['writeOffLimit'])!,
        priceToleranceBp: Math.round(Number(data.pricePercent) * 100),
        agencyHoursTolerance: data.agencyHoursTolerance,
        receiptLimitCents:
          data.receiptLimit === undefined || data.receiptLimit === ''
            ? undefined
            : money(data.receiptLimit, ['receiptLimit'])!,
        mileageRate: data.mileageRate === undefined || data.mileageRate === '' ? undefined : data.mileageRate,
      }),
    { permission: 'settings:manage' },
  );
}

export async function setCanApproveBillsAction(input: {
  userId: string;
  on: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ userId: z.uuid(), on: z.boolean() }),
    input,
    (data, ctx) => setCanApproveBills(ctx, data.userId, data.on),
    { permission: 'roles:manage' },
  );
}

export async function saveVendorBillSettingsAction(input: {
  vendorId: string;
  defaultApproverId: string | null;
  autoApprove: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ vendorId: z.uuid(), defaultApproverId: z.uuid().nullable(), autoApprove: z.boolean() }),
    input,
    (data, ctx) =>
      saveVendorBillSettings(ctx, data.vendorId, {
        defaultApproverId: data.defaultApproverId,
        autoApprove: data.autoApprove,
      }),
    { permission: 'bill:enter' },
  );
}
