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
 * Degrades quietly: no ledger schema, Ledger not in this organization's plan, or a person with no
 * Ledger role all read as `available: false` and the bill shows no Ledger line. Notes never throw.
 */
import {
  emitLedgerEvent,
  getInvoiceForSource,
  ledgerUrls,
  type InvoiceForSource,
} from '@kitstak/ledger-bridge';
import type { AppDb } from '@/server/api/db';
import { validationError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { loadReport } from '@/server/repositories/billing-reports';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';
import { bridgeDb, ledgerOrg } from './bill-changes';

export function ledgerUrl(): string {
  return resolveAppOrigin('ledger', process.env.NEXT_PUBLIC_LEDGER_URL, buildAppOriginOptions());
}

export interface BillLedgerDto {
  readonly available: boolean;
  /** The invoice this bill is on, or null when it is on none yet. */
  readonly invoice: (InvoiceForSource & { readonly url: string }) | null;
  /** Where "Send to Ledger" lands when the bill is on no invoice yet. */
  readonly ledgerUrl: string;
}

export async function billLedgerStatus(db: AppDb, auth: AuthContext, billId: string): Promise<BillLedgerDto> {
  await loadReport(db, auth, billId);
  const urls = ledgerUrls(ledgerUrl());
  const orgId = await ledgerOrg(db);
  if (!orgId) return { available: false, invoice: null, ledgerUrl: urls.home() };
  const found = await getInvoiceForSource(
    bridgeDb(db),
    { orgId, userId: auth.user.id },
    { type: 'wms_bill', id: billId },
  );
  if (found !== null && 'available' in found)
    return { available: false, invoice: null, ledgerUrl: urls.home() };
  return {
    available: true,
    invoice: found ? { ...found, url: `${ledgerUrl()}${found.path}` } : null,
    ledgerUrl: urls.home(),
  };
}

export interface SendToLedgerResult {
  readonly sent: boolean;
  readonly message: string;
}

/** "Send to Ledger": an approved bill only. Ledger makes the draft from the bill's own lines. */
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
  const orgId = await ledgerOrg(db);
  if (!orgId) return { sent: false, message: 'KitStak Ledger is not set up for this organization yet.' };
  const sent = await emitLedgerEvent(bridgeDb(db), {
    orgId,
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
