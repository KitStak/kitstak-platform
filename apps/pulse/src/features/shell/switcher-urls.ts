/**
 * The app switcher origins for one org: the paid apps always, KitStak Crew and KitStak Ledger only
 * when the shell turned them on (the preview gate, and for Ledger its tables being in this
 * database; docs/crew/SPEC.md 8.7, docs/ledger/SPEC.md 9.7). A row with no origin is hidden.
 */
export interface PreviewAppsOn {
  readonly crew?: boolean;
  readonly ledger?: boolean;
}

export function switcherUrls<T extends { readonly portal: string }>(
  base: T,
  on: PreviewAppsOn | undefined,
  origins: { readonly crew: string; readonly ledger: string },
): T & { readonly crew?: string; readonly ledger?: string } {
  return { ...base, ...(on?.crew ? { crew: origins.crew } : {}), ...(on?.ledger ? { ledger: origins.ledger } : {}) };
}
