/**
 * CSV writer: "Export everything" (LIFE-04), whose files start with a byte order
 * mark and use CRLF line ends so Excel opens them cleanly, and the cells of every other CSV of the
 * app (`csvLine`, F-170). Cells are quoted when they need it, and
 * text cells are guarded against spreadsheet formula injection the way the table export does it
 * (`toCsv` in src/features/table/table-columns.tsx): one leading apostrophe.
 */

const BOM = String.fromCharCode(0xfeff);
const TAB = String.fromCharCode(9);
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
/** A text cell that starts with one of these could run as a formula in a spreadsheet. */
const FORMULA_TRIGGERS: readonly string[] = ['=', '+', '-', '@', TAB, CR];
/** A plain number such as `-12.5` is data, never a formula. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export type CsvValue = unknown;

/** True when a spreadsheet would read the text as a formula. */
export function isFormulaLike(text: string): boolean {
  return text.length > 0 && FORMULA_TRIGGERS.includes(text[0] as string) && !PLAIN_NUMBER.test(text);
}

/** Formula guard: a text that could run as a formula gets one leading apostrophe. */
export function guardFormula(text: string): string {
  return isFormulaLike(text) ? `'${text}` : text;
}

/**
 * The text of a value: empty for null, ISO 8601 for dates, `true` or `false` for booleans, JSON for
 * lists and objects (bigint inside them as a string), and the value itself for everything else.
 */
export function csvText(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'bigint' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (value instanceof Uint8Array) return '';
  return JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === 'bigint' ? inner.toString() : inner,
  );
}

/** One cell: its text, guarded, and quoted when it holds a comma, a quote or a line break. */
export function csvCell(value: CsvValue): string {
  // Numbers and bigints are written as they are; every other kind of value is text.
  const text =
    typeof value === 'number' || typeof value === 'bigint' ? csvText(value) : guardFormula(csvText(value));
  return /[",\r\n\t]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One line of cells, without its line end. */
export function csvLine(cells: readonly CsvValue[]): string {
  return cells.map(csvCell).join(',');
}

/** A whole file: the byte order mark, the header and the lines, each ended with CRLF. */
export function csvFile(header: readonly string[], lines: readonly string[]): string {
  return `${BOM}${[csvLine(header), ...lines].join(CR + LF)}${CR}${LF}`;
}
