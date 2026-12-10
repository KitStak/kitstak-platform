/**
 * Turns plain field values ("Won", "2026-12-01", "pat@acme.com") into the CRM's stored cell values,
 * by column title. Every problem is collected, so one dry run shows them all. Pure.
 */

export interface CrmLabel {
  readonly id: string;
  readonly name: string;
  readonly isDefault?: boolean;
}

export interface CrmColumn {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly type: string;
  readonly scope: 'item' | 'subitem';
  readonly settings?: { readonly labels?: readonly CrmLabel[]; readonly currency?: string } | null;
}

export interface CrmMember {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
}

export interface Converted {
  readonly values: Readonly<Record<string, unknown>>;
  readonly problems: readonly string[];
}

const READ_ONLY_TYPES = new Set([
  'progress',
  'mirror',
  'formula',
  'last_updated',
  'creation_log',
  'item_id',
  'button',
]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/;
/** 1250, -3.5, $1,250.50. A comma only between groups of three, so "1,5" is refused, never read as 15. */
const NUMBER_RE = /^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ValueProblem extends Error {}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function listOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return list.map((entry) => {
    if (typeof entry !== 'string' || entry.trim() === '')
      throw new ValueProblem('give text, or a list of texts');
    return entry.trim();
  });
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  throw new ValueProblem('give text');
}

function numberOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && NUMBER_RE.test(value.trim()))
    return Number(value.trim().replace(/[$,]/g, ''));
  throw new ValueProblem('give a number like 1250.50');
}

function labelIds(column: CrmColumn, names: readonly string[]): string[] {
  const labels = (column.settings?.labels ?? []).filter((label) => label.name.trim() !== '');
  return names.map((name) => {
    const found = labels.find((label) => same(label.name, name));
    if (!found) {
      const known = labels.map((label) => label.name).join(', ') || 'none yet';
      throw new ValueProblem(`no label "${name}" (labels: ${known}). Add it with crm_add_labels first`);
    }
    return found.id;
  });
}

function personIds(members: readonly CrmMember[], names: readonly string[]): string[] {
  return names.map((name) => {
    const byEmail = members.filter((member) => same(member.email, name));
    const matches = byEmail.length > 0 ? byEmail : members.filter((member) => same(member.name, name));
    if (matches.length > 1)
      throw new ValueProblem(`more than one person is called "${name}". Use their email`);
    const found = matches[0];
    if (!found) throw new ValueProblem(`"${name}" is not a member of this organization`);
    return found.userId;
  });
}

function isoDate(value: string): string {
  const parsed = DATE_RE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  // The round trip refuses days that do not exist, like 2026-02-30.
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new ValueProblem('use a real YYYY-MM-DD date');
  }
  return value;
}

function dateValue(value: unknown): unknown {
  const text = textOf(value).trim();
  const withTime = DATE_TIME_RE.exec(text);
  return withTime ? { date: isoDate(withTime[1]!), time: withTime[2] } : { date: isoDate(text) };
}

function timelineValue(value: unknown): unknown {
  const pair =
    typeof value === 'string'
      ? value.split(/\s+to\s+/i)
      : [(value as { from?: unknown })?.from, (value as { to?: unknown })?.to];
  const [from, to] = pair;
  if (pair.length !== 2 || typeof from !== 'string' || typeof to !== 'string')
    throw new ValueProblem('use "YYYY-MM-DD to YYYY-MM-DD"');
  const range = { from: isoDate(from.trim()), to: isoDate(to.trim()) };
  if (range.from > range.to) throw new ValueProblem('the start is after the end');
  return range;
}

function currencyValue(column: CrmColumn, value: unknown): unknown {
  if (typeof value === 'object' && value !== null) {
    const { amount, currency } = value as { amount?: unknown; currency?: unknown };
    return {
      amount: numberOf(amount),
      currency: typeof currency === 'string' ? currency.toUpperCase() : (column.settings?.currency ?? 'USD'),
    };
  }
  return { amount: numberOf(value), currency: column.settings?.currency ?? 'USD' };
}

function checkboxValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string' && /^(yes|true)$/i.test(value.trim())) return true;
  if (typeof value === 'string' && /^(no|false)$/i.test(value.trim())) return false;
  throw new ValueProblem('give true or false');
}

function itemIds(value: unknown): string[] {
  const ids = listOf(value);
  const bad = ids.find((id) => !UUID_RE.test(id));
  if (bad) throw new ValueProblem(`"${bad}" is not a record id. Find ids with crm_search_items`);
  return ids;
}

function cell(column: CrmColumn, value: unknown, members: readonly CrmMember[]): unknown {
  switch (column.type) {
    case 'text':
    case 'long_text':
      return textOf(value);
    case 'number':
    case 'rating':
      return numberOf(value);
    case 'status': {
      const [name, ...more] = listOf(value);
      if (more.length > 0) throw new ValueProblem('a status has one label');
      return { labelId: labelIds(column, [name!])[0] };
    }
    case 'dropdown':
      return { labelIds: labelIds(column, listOf(value)) };
    case 'people':
      return { ids: personIds(members, listOf(value)) };
    case 'date':
      return dateValue(value);
    case 'timeline':
      return timelineValue(value);
    case 'currency':
      return currencyValue(column, value);
    case 'email':
      return { email: textOf(value).trim() };
    case 'phone':
      return { phone: textOf(value).trim() };
    case 'link':
      return { url: textOf(value).trim() };
    case 'tags':
      return { tags: listOf(value) };
    case 'checkbox':
      return checkboxValue(value);
    case 'connect_boards':
      return { itemIds: itemIds(value) };
    case 'location':
      return { address: textOf(value).trim() };
    case 'country':
      return { code: textOf(value).trim().toUpperCase() };
    case 'files':
      throw new ValueProblem('files cannot be added here');
    default:
      throw new ValueProblem(
        READ_ONLY_TYPES.has(column.type)
          ? 'this column is worked out by KitStak'
          : `a ${column.type} column cannot be set here`,
      );
  }
}

/** The column with this title or key. A title wins; two columns with one title need the key. */
export function findColumn(columns: readonly CrmColumn[], field: string): CrmColumn | string {
  const byTitle = columns.filter((column) => same(column.title, field));
  if (byTitle.length === 1) return byTitle[0]!;
  const byKey = columns.find((column) => column.key === field);
  if (byKey) return byKey;
  if (byTitle.length > 1) {
    return `${field}: more than one column has this title. Use its key: ${byTitle.map((column) => column.key).join(', ')}`;
  }
  return `${field}: no such column. Columns: ${columns.map((column) => column.title).join(', ')}`;
}

export function convertFields(
  fields: Readonly<Record<string, unknown>>,
  columns: readonly CrmColumn[],
  members: readonly CrmMember[],
): Converted {
  // A Map, because a column key can be any slug, "constructor" included.
  const values = new Map<string, unknown>();
  const problems: string[] = [];
  for (const [field, value] of Object.entries(fields)) {
    const column = findColumn(columns, field);
    if (typeof column === 'string') {
      problems.push(column);
      continue;
    }
    if (column.type === 'name') {
      problems.push(`${field}: set the record name with "name", not as a field`);
      continue;
    }
    if (values.has(column.key)) {
      problems.push(`${field}: the column "${column.title}" is given twice`);
      continue;
    }
    try {
      // Null clears a cell, but not one KitStak works out.
      values.set(
        column.key,
        value === null && !READ_ONLY_TYPES.has(column.type) ? null : cell(column, value, members),
      );
    } catch (error: unknown) {
      if (!(error instanceof ValueProblem)) throw error;
      problems.push(`${field}: ${error.message}.`);
    }
  }
  return { values: Object.fromEntries(values), problems };
}

/** A plain text comment as the CRM's rich text document. No mentions: nobody is notified by name. */
export function textDoc(text: string): { type: 'doc'; content: unknown[] } {
  return {
    type: 'doc',
    content: text.split(/\r?\n/).map((line) => ({
      type: 'paragraph',
      ...(line === '' ? {} : { content: [{ type: 'text', text: line }] }),
    })),
  };
}
