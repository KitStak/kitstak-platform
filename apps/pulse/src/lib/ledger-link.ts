/**
 * Links into KitStak Ledger that client components can build (docs/ledger/SPEC.md 9.4): an invoice
 * number Ledger sent opens that invoice. NEXT_PUBLIC_LEDGER_URL is inlined at build time.
 */
export function ledgerBase(): string {
  return (process.env.NEXT_PUBLIC_LEDGER_URL || 'http://localhost:3700').replace(/\/+$/, '');
}

/** The Ledger page of one invoice, by its number. */
export function ledgerInvoiceHref(number: string): string {
  return `${ledgerBase()}/invoices/${encodeURIComponent(number)}`;
}

/** A new Ledger invoice for one shared customer, filled from what Pulse says is ready to bill. */
export function ledgerNewInvoiceHref(coreCustomerId: string): string {
  return `${ledgerBase()}/invoices/new?from=pulse&customer=${encodeURIComponent(coreCustomerId)}`;
}
