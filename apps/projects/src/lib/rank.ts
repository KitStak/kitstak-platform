/**
 * Fractional ranking for manual ordering. The helpers live in `@kitstak/db/rank` so pm-bridge (tasks
 * made from CRM, WMS, Portal and Ledger) and CRM rank next to the same stored rows the same way,
 * including rows whose position is not a valid key (such as `z00023`).
 */
export {
  compareRank,
  isRank,
  rankAfter,
  rankBefore,
  rankBetween,
  rankForIndex,
  ranksBetween,
} from '@kitstak/db/rank';
