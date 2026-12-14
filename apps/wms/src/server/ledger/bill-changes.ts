/**
 * WMS tells KitStak Ledger about every change to a bill Ledger may hold (docs/ledger/SPEC.md 9.3,
 * F-119): approved, moved back to Draft, recalculated, renumbered, canceled, deleted or exported to
 * accounting (F-125). Each change leaves a `wms_bill_changed` note through @kitstak/ledger-bridge, in
 * the same transaction as the change, so a change that rolls back leaves no note. Ledger reads the
 * bill as it is when it takes the note in: it redraws its draft invoice, keeps the draft waiting
 * while the bill is back in Draft, removes it when the bill is canceled, deleted or exported, and
 * flags a sent invoice instead of changing it. A new bill number in Edit Info (`renumbered`) goes on
 * Ledger's draft, and flags a sent invoice that shows the old one.
 *
 * The note carries what changed (`changes`, kept across notes that land on one pending row) and
 * the bill number, which Ledger cannot read any more once a bill is deleted.
 *
 * Only for the organization that owns this warehouse schema, and only when Ledger is installed and
 * the organization has Ledger, or had it (`ledgerNoteOrg`): a bill may be on a Ledger invoice even
 * while Ledger is view only or lapsed, so the note is kept and Ledger takes it in once it is back in
 * full (it takes nothing in before). An organization that never had Ledger gets nothing, as before.
 * On the legacy path every read runs in a savepoint, so the WMS change never fails or aborts because
 * of Ledger.
 */
import { publishBillChange } from '@kitstak/events';
import { providerFor, WMS_PROVIDERS } from '@kitstak/capabilities/registry';
import {
  emitLedgerEvent,
  ledgerAvailability,
  wmsBillsInLedger,
  type BridgeExecutor,
  type WmsBillInLedger,
} from '@kitstak/ledger-bridge';
import {
  getEntitlements,
  getModuleAccess,
  siblingLevel,
  type EntitlementsDb,
  type ModuleAccess,
  type SiblingLevel,
  type SiblingUse,
} from '@kitstak/entitlements';
import type { AppDb } from '@/server/api/db';
import { entitlementsAllowAll, siblingAccessForOrg } from '@/server/auth/entitlements';
import { warehouseOrgId } from '@/server/auth/credentials';

export type BillChange =
  'approved' | 'moved_to_draft' | 'recalculated' | 'renumbered' | 'canceled' | 'deleted' | 'exported';

export interface BillChangeNote {
  readonly id: string;
  readonly billNumber: string;
  readonly change: BillChange;
}

export const bridgeDb = (db: AppDb) => db as unknown as BridgeExecutor;

/** Ledger for one use (CR-4, F-127): the organization, the level and whether Ledger is view only. */
export interface LedgerReach {
  readonly orgId: string;
  /** `full`, `read_only` (shown read only) or `off`. */
  readonly level: SiblingLevel;
  /** Ledger is view only: a write is refused with that reason, not as "not set up". */
  readonly viewOnly: boolean;
}

/**
 * The organization and Ledger's level for `use` when Ledger is installed, else null (CR-4, F-127).
 * `read` (the bill's Ledger line) shows a view only Ledger read only; `write` (Send to Ledger) needs
 * full access; a locked Ledger, or a failed read, is `off` for both. Never throws. The reads run in
 * a savepoint: a failed read inside the caller's transaction rolls back only the savepoint, never
 * the caller's work.
 */
export async function ledgerLevel(db: AppDb, use: SiblingUse): Promise<LedgerReach | null> {
  try {
    return await db.transaction(async (sp) => {
      if (!(await ledgerAvailability(bridgeDb(sp))).available) return null;
      const orgId = await warehouseOrgId(sp);
      const access = await siblingAccessForOrg(
        sp,
        orgId,
        providerFor(WMS_PROVIDERS.billing),
        WMS_PROVIDERS.billing,
      );
      return { orgId, level: siblingLevel(access, use), viewOnly: access === 'read_only' };
    });
  } catch {
    return null;
  }
}

/**
 * The organization when Ledger is installed and the organization has a Ledger entitlement in any
 * state (full, view only, lapsed, canceled: the row is kept as history), else null. Any Ledger it
 * ever had may hold this warehouse's bills on invoices, so their changes are noted whatever the plan
 * says now. Strict publication propagates lookup failures.
 */
export async function ledgerNoteOrg(db: AppDb, strict = false): Promise<string | null> {
  try {
    return await db.transaction(async (sp) => {
      const state = await ledgerAvailability(bridgeDb(sp));
      if (!state.available) {
        if (strict && state.reason !== 'not_installed')
          throw new Error('Could not check Ledger availability');
        return null;
      }
      const orgId = await warehouseOrgId(sp);
      if (entitlementsAllowAll()) return orgId;
      return (await getEntitlements(sp as unknown as EntitlementsDb, orgId)).ledger ? orgId : null;
    });
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}

/**
 * Leaves one `wms_bill_changed` note per entry. Call it with the transaction that made the change.
 * Two entries for one bill (renumbered and approved in one edit) land on one pending row with both
 * changes, in order. Returns the count. The legacy path is best effort.
 */
export async function noteBillChanges(
  db: AppDb,
  notes: readonly BillChangeNote[],
  now: Date = new Date(),
): Promise<number> {
  if (notes.length === 0) return 0;
  const useOutbox = process.env.KITSTAK_BILL_CHANGES_OUTBOX === '1';
  const orgId = await ledgerNoteOrg(db, useOutbox);
  if (!orgId) return 0;
  // Opt-in only after Ledger understands the new kinds. Outbox failures abort the change.
  if (useOutbox) {
    for (const note of notes) await publishBillChange(bridgeDb(db), orgId, note, now);
    return notes.length;
  }
  let written = 0;
  for (const note of notes) {
    try {
      const ok = await emitLedgerEvent(bridgeDb(db), {
        orgId,
        kind: 'wms_bill_changed',
        targetId: note.id,
        payload: {
          billNumber: note.billNumber,
          change: note.change,
          changes: [{ change: note.change, at: now.toISOString() }],
        },
      });
      if (ok) written += 1;
    } catch (error) {
      console.error('[wms] ledger change note failed', error instanceof Error ? error.message : error);
    }
  }
  return written;
}

/** Whether Ledger holds a bill: a live draft or invoice made from it, or a read that failed. */
export type LedgerHold =
  | { readonly kind: 'free' }
  | ({ readonly kind: 'held'; readonly ledgerAccess: ModuleAccess } & WmsBillInLedger)
  | { readonly kind: 'unknown' };

const FREE: LedgerHold = { kind: 'free' };
const UNKNOWN: LedgerHold = { kind: 'unknown' };

/**
 * Does Ledger hold this bill (F-125, owner review OR-75: a bill is invoiced in one place only)? Asked
 * before the bill is exported to accounting. It answers whatever the person's Ledger role: a bill on
 * a Ledger draft or invoice is billed there either way. `free` without Ledger in the database;
 * `unknown` when a read failed, and the export then refuses.
 *
 * Ledger's plan counts for a draft only. With Ledger in full access its draft holds the bill (someone
 * can delete it or send it). With Ledger view only or locked (a lapsed plan) nobody can do either, so
 * an unsent draft does not hold the bill: the export goes ahead and leaves its `exported` note, and
 * Ledger removes that draft when it takes the note in (and refuses to send it before). A sent invoice
 * holds the bill in any plan; `ledgerAccess` lets the export say what a person can do about it.
 *
 * Never throws. Every read runs in one savepoint, so a failed read rolls back only the savepoint and
 * the caller's transaction never aborts because of Ledger.
 */
export async function ledgerHold(db: AppDb, billId: string): Promise<LedgerHold> {
  try {
    return await db.transaction(async (sp) => {
      const installed = await ledgerAvailability(bridgeDb(sp));
      if (!installed.available) return installed.reason === 'not_installed' ? FREE : UNKNOWN;
      const orgId = await warehouseOrgId(sp);
      const found = await wmsBillsInLedger(bridgeDb(sp), orgId, [billId]);
      if (!found.available) return found.reason === 'not_installed' ? FREE : UNKNOWN;
      const held = found.held[billId.toLowerCase()];
      if (!held) return FREE;
      const ledgerAccess = entitlementsAllowAll()
        ? 'full'
        : await getModuleAccess(sp as unknown as EntitlementsDb, orgId, 'ledger');
      if (held.draft && ledgerAccess !== 'full') return FREE;
      return { kind: 'held', draft: held.draft, ledgerAccess };
    });
  } catch {
    return UNKNOWN;
  }
}
