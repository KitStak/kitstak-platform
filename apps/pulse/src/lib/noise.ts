/**
 * Small rules that keep a page quiet (docs/design/UI-NOISE.md). Pure, so each rule is tested once
 * and every page applies it the same way.
 */

/**
 * The count chips to draw (rule 2): one at zero is left out unless it is the active filter. With
 * nothing left there is no row, so the page also leaves out "All".
 */
export function visibleChips<T extends { readonly id: string; readonly count: number }>(
  chips: readonly T[],
  active: readonly string[] = [],
): readonly T[] {
  return chips.filter((chip) => chip.count > 0 || active.includes(chip.id));
}

/** True when a trend says something (rule 4): a chart with one point is not drawn. */
export function hasTrend(points: readonly (number | null | undefined)[]): boolean {
  return points.filter((point) => point !== null && point !== undefined).length > 1;
}

/** True when a ranking or a split says something (rule 4): one row at 100% does not. */
export function hasRanking(rows: readonly unknown[]): boolean {
  return rows.length > 1;
}

/** True when a number earns a card (rule 4): nothing yet, or nothing at all, does not. */
export function worthACard(value: number | string | bigint | null | undefined): boolean {
  if (value === null || value === undefined || value === '') return false;
  const number = Number(value);
  return Number.isFinite(number) && number !== 0;
}
