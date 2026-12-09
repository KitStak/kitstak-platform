/**
 * Small, pure rules from docs/design/UI-NOISE.md: which chips and tabs are worth drawing, when a
 * chart has anything to show, and counted words ("1 task", "2 tasks").
 */

export interface CountedChip<T extends string> {
  readonly value: T;
  /** `null` means "not a count" (the chip always has something behind it, or is still loading). */
  readonly count: number | null;
}

/**
 * Rule 2, "Nothing at zero": a chip with 0 is left out unless it is the active one, the `all` chip
 * stays while at least one other chip does, and with nothing left the row is empty (not drawn).
 */
export function visibleChips<C extends CountedChip<string>>(
  chips: readonly C[],
  active: C['value'],
  all: C['value'],
): readonly C[] {
  const others = chips.filter(
    (chip) => chip.value !== all && (chip.count === null || chip.count > 0 || chip.value === active),
  );
  if (others.length === 0) return [];
  const kept = new Set(others.map((chip) => chip.value));
  return chips.filter((chip) => chip.value === all || kept.has(chip.value));
}

/** Rule 4: a chart with one point is not drawn. True when at least two points carry a value above 0. */
export function hasTrend(values: readonly (number | null | undefined)[]): boolean {
  return values.filter((value) => typeof value === 'number' && value > 0).length >= 2;
}

/** "1 task", "3 tasks". The caller gives both words, so the plural is always a real one. */
export function countOf(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The Projects toolbar holds the only way to completed and archived projects, so it is drawn while there is
 * a project in any state, or while it is in use.
 */
export function showsDirectoryToolbar(input: {
  readonly active: number;
  readonly completed: number;
  readonly archived: number;
  readonly inUse: boolean;
}): boolean {
  return input.inUse || input.active + input.completed + input.archived > 0;
}

/** From this many items a list earns a totals row, a search and filters above it. */
export const ENOUGH_TO_FILTER = 3;
