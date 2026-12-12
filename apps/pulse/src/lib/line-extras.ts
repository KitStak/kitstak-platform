/**
 * Scrap, Rework and Overtime on a line a person types (F-27). On a job a program in Projects feeds
 * (from builds or the warehouse bill) they mean nothing for 3PL work: Log work hides them, and the
 * server refuses a new or higher value. A value already saved stays, and may be lowered or cleared.
 * Pure, shared by the server refusal and the Log work screens.
 */
export const LINE_EXTRA_FIELDS = ['unitsScrap', 'unitsRework', 'overtimeHours'] as const;
export type LineExtraField = (typeof LINE_EXTRA_FIELDS)[number];
const LINE_EXTRA_LABELS: Readonly<Record<LineExtraField, string>> = {
  unitsScrap: 'Scrap',
  unitsRework: 'Rework',
  overtimeHours: 'Overtime',
};

/** "Scrap and Rework are not logged on this job. ..." for the fields refused. */
export function lineExtrasRefusal(fields: readonly LineExtraField[]): string {
  const names = LINE_EXTRA_FIELDS.filter((field) => fields.includes(field)).map(
    (field) => LINE_EXTRA_LABELS[field],
  );
  const list =
    names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
  return `${list} ${names.length > 1 ? 'are' : 'is'} not logged on this job. A program in Projects feeds it, so type hours and crew here.`;
}

/**
 * The extras a typed line raises: above what the line already holds on the same job, or above 0 for
 * a new line or a line moved to this job.
 */
export function raisedLineExtras(
  values: Readonly<Record<LineExtraField, string | null | undefined>>,
  existing: Readonly<Record<LineExtraField, string | null | undefined>> | null,
): LineExtraField[] {
  const num = (value: string | null | undefined): number => Number(value ?? 0) || 0;
  return LINE_EXTRA_FIELDS.filter((field) => num(values[field]) > (existing ? num(existing[field]) : 0));
}

/** Scrap and Rework are day totals in the day form: it puts them on the first line of the day. */
export const DAY_TOTAL_EXTRAS = ['unitsScrap', 'unitsRework'] as const satisfies readonly LineExtraField[];

/**
 * The day totals a day save raises: the sum over the lines as they will be saved against the sum
 * over the day as it was read (every row the save replaces, kept or removed). The caller gives
 * each line its saved value for a field it leaves out, the way the save keeps it. Moving a saved
 * value from one line to another, or onto the line that stays when one is removed, is not a raise.
 */
export function raisedDayTotals(
  lines: readonly Partial<Record<LineExtraField, string | null | undefined>>[],
  saved: readonly Partial<Record<LineExtraField, string | null | undefined>>[],
): LineExtraField[] {
  const num = (value: string | null | undefined): number => Number(value ?? 0) || 0;
  const sum = (rows: typeof lines, field: LineExtraField) =>
    Math.round(rows.reduce((total, row) => total + num(row[field]), 0) * 1000);
  return DAY_TOTAL_EXTRAS.filter((field) => sum(lines, field) > sum(saved, field));
}
