/** Which sibling row (a Pulse site or a WMS warehouse) a Crew site links to on sync. Pure module. */
export interface LinkCandidate {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/**
 * The sibling row a Crew site should link to: same code, then same name, then (when Crew has one
 * unlinked site and the app has one unclaimed row) that pair. A row already linked is never reused.
 */
export function pickSiteLink<T extends LinkCandidate>(
  site: { readonly code: string; readonly name: string },
  candidates: readonly T[],
  taken: ReadonlySet<string>,
  unlinkedSites: number,
): T | undefined {
  const open = candidates.filter((row) => !taken.has(row.id));
  const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
  return (
    open.find((row) => same(row.code, site.code)) ??
    open.find((row) => same(row.name, site.name)) ??
    (unlinkedSites === 1 && open.length === 1 ? open[0] : undefined)
  );
}
