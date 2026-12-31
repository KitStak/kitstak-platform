/**
 * @kitstak/ledger-bridge: how CRM, Pulse, Portal, Projects, WMS and Crew read KitStak Ledger
 * through the shared database (docs/ledger/SPEC.md section 9.1).
 *
 *   Availability  ledgerAvailability (is the ledger schema there, cached 60 s)
 *   Access        resolveLedgerAccess, resolveAccess, listLedgerAccess, canClaim, rightsFor
 *   Links         ledgerUrls(base)
 *
 *   Money         getCustomerBalance(s), listOpenInvoices, getInvoiceForSource, getMoneyTiles, getAttentionCount
 *   WMS bills     wmsBillsInLedger (which bills Ledger holds, before WMS exports one to accounting)
 *   Overhead      getOverheadSummary (Portal: what it costs to keep the doors open, by company cost category)
 *   Setup         getSetupSignals (Portal guide)
 *   Pulse         feedForPulse, collectionsForPulse, ledgerHasSentInvoices
 *   Events        emitLedgerEvent (siblings tell Ledger a source changed)
 * Every call takes the host's Drizzle executor; reads never throw.
 */
export { ledgerAvailability, resetLedgerAvailability } from './availability';
export {
  projectLedgerAccess,
  resolveLedgerAccess,
  resolveAccess,
  listLedgerAccess,
  canClaim,
  parseOrgRole,
  ledgerRoleFromOrgRole,
  NO_ACCESS,
  type AccessInputs,
  type OrgRole,
  type ResolvedMember,
} from './access';
export { rightsFor, roleHas, usesSeat, LEDGER_SEATS } from './rights';
export { ledgerUrls, type LedgerUrls, type InvoiceSource } from './urls';
export { rowsOf, type BridgeExecutor } from './executor';
export {
  getCustomerBalance,
  getCustomerBalances,
  listOpenInvoices,
  getInvoiceForSource,
  getMoneyTiles,
  getAttentionCount,
  getSetupSignals,
  getPastDueCustomers,
  customersForCrmItems,
  getOverheadSummary,
  wmsBillsInLedger,
} from './reads';
export {
  feedForPulse,
  collectionsForPulse,
  ledgerHasSentInvoices,
  COMPANY_COST_CATEGORIES,
} from './pulse-feed';
export { emitLedgerEvent, type LedgerEventInput } from './events';
export * from './types';
export { acceptedPricing, mayReadPricing, type PricedLine } from './estimate-pricing';
