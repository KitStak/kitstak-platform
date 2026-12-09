/**
 * How wide the board toolbar wants to be and which controls keep their labels. It shares a row with
 * the view tabs, so `basis` decides when the row wraps. Pure.
 */

/** The table has search, person, filter, sort, hide and group by; other views have person and filter. */
const TABLE = { basis: 500, full: 780, icons: 500 } as const;
const OTHER = { basis: 260, full: 240, icons: 160 } as const;
/** "Save to this view" and "Reset" appear while the view has unsaved changes. */
const DIRTY_EXTRA = 180;

export interface ToolbarLayout {
  /** Flex basis in px. */
  readonly basis: number;
  /** Labels are dropped from the secondary controls. */
  readonly iconOnly: boolean;
  /** Secondary controls move into the "…" menu. */
  readonly compact: boolean;
}

export function toolbarLayout(input: {
  readonly width: number;
  readonly isTable: boolean;
  readonly isDirty: boolean;
}): ToolbarLayout {
  const limits = input.isTable ? TABLE : OTHER;
  const extra = input.isDirty ? DIRTY_EXTRA : 0;
  return {
    basis: input.isTable ? limits.basis : limits.basis + extra,
    iconOnly: input.width < limits.full + extra,
    compact: input.width < limits.icons,
  };
}
