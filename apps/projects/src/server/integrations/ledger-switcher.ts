/**
 * The KitStak Ledger row of the app switcher (docs/ledger/SPEC.md 9.7): Ledger's origin when the
 * preview gate lets this org in and Ledger's tables are in this database, read through
 * `@kitstak/ledger-bridge`. Null otherwise, and on any error, so the row simply stays hidden.
 */
import 'server-only';
import { ledgerOpenFor, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { previewAccess } from '@kitstak/entitlements';
import { db } from '@/server/db';
import { ledgerUrl } from '@/server/env';

export async function ledgerSwitcherUrl(
  orgId: string,
  executor: BridgeExecutor = db as unknown as BridgeExecutor,
  gate: (orgId: string) => 'full' | 'read_only' | 'locked' = (id) => previewAccess('ledger', id),
): Promise<string | null> {
  try {
    return (await ledgerOpenFor(executor, orgId, gate)).open ? ledgerUrl() : null;
  } catch {
    return null;
  }
}
