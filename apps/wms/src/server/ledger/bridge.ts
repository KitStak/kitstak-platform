import { decimalToCents } from '@kitstak/programs-engine/money';
/**
 * KitStak Ledger inside the WMS (docs/ledger/SPEC.md 9.3): "Send to Ledger" on an approved bill,
 * and the line on the bill that says which invoice it is on. Everything goes through
 * @kitstak/ledger-bridge on the WMS's own database handle (one shared Postgres).
 *
 * Sending leaves a `wms_bill_sent` note in Ledger; Ledger drafts the invoice from the bill on its
 * next tick or when someone opens its invoice list, with the bill's exact amounts. Every later
 * change to the bill (approved, moved back to Draft, recalculated, canceled, deleted) leaves
 * `wms_bill_changed` from the change itself (`bill-changes.ts`), so Ledger redraws, holds or removes
 * its draft, or flags a sent invoice.
 *
 * The sibling rule (CR-4, F-127): the Ledger line is a read, so a view only Ledger still shows it,
 * read only (`readOnly`, no "Send to Ledger"). Sending is a write and needs Ledger at full access;
 * the server refuses it while Ledger is view only. A locked Ledger is off for both.
 *
 * Degrades quietly: no ledger schema, Ledger locked for this organization, or a person with no
 * Ledger role all read as `available: false` and the bill shows no Ledger line. Notes never throw.
 */
import {
  emitLedgerEvent,
  getInvoiceForSource,
  ledgerUrls,
  type InvoiceForSource,
} from '@kitstak/ledger-bridge';
import { publishBill } from '@kitstak/events';
import type { AppDb } from '@/server/api/db';
import { AppError, validationError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { loadReport } from '@/server/repositories/billing-reports';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';
import { bridgeDb, ledgerLevel, type LedgerReach } from './bill-changes';

export function ledgerUrl(): string {
  return resolveAppOrigin('ledger', process.env.NEXT_PUBLIC_LEDGER_URL, buildAppOriginOptions());
}

export interface BillLedgerDto {
  readonly available: boolean;
  /** True when Ledger is view only: the line shows, and nothing can be sent to Ledger from here. */
  readonly readOnly: boolean;
  /** The invoice this bill is on, or null when it is on none yet. */
  readonly invoice: (InvoiceForSource & { readonly url: string }) | null;
  /** Where "Send to Ledger" lands when the bill is on no invoice yet. */
  readonly ledgerUrl: string;
}

/** The bill's Ledger line is a display read (CR-4): a view only Ledger still shows it, read only. */
export async function ledgerLineReach(db: AppDb): Promise<LedgerReach | null> {
  return await ledgerLevel(db, 'read');
}

/** "Send to Ledger" writes into Ledger, so it needs Ledger at full access (CR-4, OR-103). */
export async function ledgerSendReach(db: AppDb): Promise<LedgerReach | null> {
  return await ledgerLevel(db, 'write');
}

/** The sentence for a send refused because Ledger is view only. */
export const LEDGER_VIEW_ONLY_MESSAGE =
  'KitStak Ledger is view only right now, so bills cannot be sent to it. Pick a plan in the Portal to send them.';

export async function billLedgerStatus(db: AppDb, auth: AuthContext, billId: string): Promise<BillLedgerDto> {
  await loadReport(db, auth, billId);
  const urls = ledgerUrls(ledgerUrl());
  const off: BillLedgerDto = { available: false, readOnly: false, invoice: null, ledgerUrl: urls.home() };
  const reach = await ledgerLineReach(db);
  if (!reach || reach.level === 'off') return off;
  const found = await getInvoiceForSource(
    bridgeDb(db),
    { orgId: reach.orgId, userId: auth.user.id },
    { type: 'wms_bill', id: billId },
  );
  if (found !== null && 'available' in found) return off;
  return {
    available: true,
    readOnly: reach.level === 'read_only',
    invoice: found ? { ...found, url: `${ledgerUrl()}${found.path}` } : null,
    ledgerUrl: urls.home(),
  };
}

export interface SendToLedgerResult {
  readonly sent: boolean;
  readonly message: string;
}

/**
 * "Send to Ledger": an approved bill only, with Ledger at full access (refused while Ledger is view
 * only). Ledger makes the draft from the bill's own lines.
 */
export async function sendBillToLedger(
  db: AppDb,
  auth: AuthContext,
  billId: string,
): Promise<SendToLedgerResult> {
  const bill = await loadReport(db, auth, billId);
  if (bill.billStatus !== 'Approved')
    throw validationError('Approve the bill first. Only an approved bill goes to Ledger.');
  if (bill.exportedToIntegration)
    throw validationError(
      `Bill ${bill.billNumber} was exported to accounting, so it does not go to Ledger. A bill is invoiced in one place only.`,
    );
  const reach = await ledgerSendReach(db);
  if (reach?.level !== 'full') {
    if (reach?.viewOnly) throw new AppError('INVALID_STATE', LEDGER_VIEW_ONLY_MESSAGE);
    return { sent: false, message: 'KitStak Ledger is not set up for this organization yet.' };
  }
  // The API supplies the open warehouse transaction. A failed outbox insert must propagate.
  const sent =
    process.env.KITSTAK_BILL_OUTBOX === '1'
      ? Boolean(
          await publishBill(bridgeDb(db), {
            tenantId: reach.orgId,
            actorId: auth.user.id,
            entityVersion: bill.version,
            payload: {
              billId: bill.id,
              billNumber: bill.billNumber,
              customerId: bill.clientId,
              periodStart: bill.periodStart,
              periodEnd: bill.periodEnd,
              totalCents: Number(decimalToCents(bill.totalPrice)),
            },
          }),
        )
      : await emitLedgerEvent(bridgeDb(db), {
          orgId: reach.orgId,
          kind: 'wms_bill_sent',
          targetId: bill.id,
          payload: { billNumber: bill.billNumber },
        });
  return sent
    ? {
        sent: true,
        message: `Bill ${bill.billNumber} is on its way to Ledger. A draft invoice with the same amounts appears there in a minute.`,
      }
    : { sent: false, message: 'Ledger did not take the bill. Try again in a minute.' };
}
