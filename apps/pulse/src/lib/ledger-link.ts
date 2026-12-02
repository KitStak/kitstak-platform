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
