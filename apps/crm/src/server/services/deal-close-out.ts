/**
 * A deal that reaches a won or lost stage leaves the open pipeline (fix F-12): its close
 * probability goes to 100% (won) or 0% (lost), so the forecast column counts it at its real
 * worth, and it moves to the board's "Closed won" or "Closed lost" group.
 *
 * Applied when a person changes the stage of one deal (`updateItem`). A probability typed in the
 * same change wins, and a board without those columns or groups is left as it is. Pure apart from
 * `dealCloseOutGroup`, which reads the board's groups.
 */
import { and, asc, eq, isNull } from 'drizzle-orm';
import { groups } from '@/server/db/schema';
import type { ValidationColumn, ValuesPatch } from './cell-validation';
import type { ServiceContext } from './context';
import type { StageKind } from './crm-contracts';
import { stageKindOf } from './crm-model';

interface LabelSetting {
  readonly id: string;
  readonly name?: string;
  readonly isDone?: boolean;
}

/** The kind (open, won, lost) of the stage a status value points at, or null when it is not a known label. */
export function stageKindOfValue(
  column: Pick<ValidationColumn, 'settings'> | undefined,
  value: unknown,
): StageKind | null {
  const labelId = value && typeof value === 'object' ? (value as { labelId?: unknown }).labelId : null;
  if (typeof labelId !== 'string') return null;
  const labels = ((column?.settings as { labels?: readonly LabelSetting[] } | null)?.labels ??
    []) as readonly LabelSetting[];
  const label = labels.find((entry) => entry.id === labelId);
  if (!label) return null;
  return stageKindOf({ id: label.id, name: label.name ?? '', isDone: label.isDone });
}

export interface DealCloseOut {
  /** Values to add to the change: the close probability. */
  readonly values: ValuesPatch;
  /** The group the deal moves to, by title: "Closed won" or "Closed lost". */
  readonly groupTitle: RegExp | null;
}

/**
 * What closing a deal changes, from the board's columns, the deal's values and the change asked
 * for. Null when the change does not move the stage to won or lost.
 */
export function dealCloseOut(
  columns: readonly Pick<ValidationColumn, 'key' | 'type' | 'settings'>[],
  before: Readonly<Record<string, unknown>>,
  patch: ValuesPatch,
): DealCloseOut | null {
  if (!('stage' in patch)) return null;
  const stage = columns.find((column) => column.key === 'stage' && column.type === 'status');
  const kind = stageKindOfValue(stage, patch.stage);
  if (kind !== 'won' && kind !== 'lost') return null;
  if (stageKindOfValue(stage, before.stage) === kind) return null;
  const values: ValuesPatch = {};
  const probability = columns.find((column) => column.key === 'probability' && column.type === 'number');
  if (probability && !('probability' in patch)) values.probability = kind === 'won' ? 100 : 0;
  return { values, groupTitle: kind === 'won' ? /^closed[\s_-]*won$/i : /^closed[\s_-]*lost$/i };
}

/** The live group of the board whose title matches, or null. */
export async function dealCloseOutGroup(
  ctx: ServiceContext,
  boardId: string,
  title: RegExp,
): Promise<string | null> {
  const rows = await ctx.db
    .select({ id: groups.id, title: groups.title })
    .from(groups)
    .where(
      and(
        eq(groups.boardId, boardId),
        eq(groups.orgId, ctx.orgId),
        isNull(groups.deletedAt),
        isNull(groups.archivedAt),
      ),
    )
    .orderBy(asc(groups.position));
  return rows.find((row) => title.test(row.title.trim()))?.id ?? null;
}
