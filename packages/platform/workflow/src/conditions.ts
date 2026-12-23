/**
 * Rule conditions: one evaluator for every app's rules (CORE-15).
 *
 * Facts are a flat record the app builds from its record: `{ status: "won", tags: ["a", "b"] }`.
 * A fact that is a list matches when any element matches; a negative comparator must hold for
 * every element. The value "Empty" in an `in` or `notIn` list matches an empty fact.
 *
 * The comparators and their meaning are the ones the WMS rules already store
 * (apps/wms/src/server/domain/conditions.ts), so its rules move unchanged; the narrower condition
 * sets of the CRM and Projects map onto them.
 */
import { parseDateSpec, resolveDateRange } from './date-spec';

export const COMPARATORS = [
  'equals',
  'notEquals',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'in',
  'notIn',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'isEmpty',
  'isNotEmpty',
  'dateIs',
] as const;
export type Comparator = (typeof COMPARATORS)[number];

export const MATCH_MODES = ['All', 'Any'] as const;
export type MatchMode = (typeof MATCH_MODES)[number];

export type ConditionValue = string | number | boolean | null | readonly (string | number)[];

export interface Condition {
  readonly field: string;
  readonly comparator: Comparator;
  readonly value?: ConditionValue;
}

/** One level of nesting: `[A, { group: "Any", conditions: [B, C] }]` with All reads "A and (B or C)". */
export interface ConditionGroup {
  readonly group: MatchMode;
  readonly conditions: readonly Condition[];
}

export type ConditionNode = Condition | ConditionGroup;

export type FactValue = string | number | boolean | null | undefined | readonly (string | number | null)[];
export type Facts = Readonly<Record<string, FactValue>>;

export const MAX_CONDITIONS = 50;

export const isConditionGroup = (node: ConditionNode): node is ConditionGroup =>
  typeof node === 'object' && node !== null && 'group' in node && Array.isArray(node.conditions);

const EMPTY_TOKEN = 'empty';
const isBlank = (v: unknown): boolean => v === null || v === undefined || v === '';
const norm = (v: unknown): string => (isBlank(v) ? '' : String(v).toLowerCase());
const first = (v: ConditionValue | undefined): unknown => (Array.isArray(v) ? v[0] : v);
const asList = (v: ConditionValue | undefined): (string | number)[] =>
  Array.isArray(v)
    ? [...v]
    : v === null || typeof v === 'boolean'
      ? [String(v)]
      : // A stored condition with no value reads as the empty value, as it always has in the WMS.
        [v as string];

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function inList(fact: unknown, list: readonly (string | number)[]): boolean {
  const wanted = list.map(norm);
  if (isBlank(fact)) return wanted.includes(EMPTY_TOKEN) || wanted.includes('');
  return wanted.includes(norm(fact));
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A date only fact ("2026-12-01") compares by calendar day; a timestamp compares by instant. */
export function matchesDateSpec(fact: unknown, value: ConditionValue | undefined, now: Date): boolean {
  const spec = parseDateSpec(String(first(value) ?? ''));
  if (!spec || isBlank(fact)) return false;
  const raw = String(fact).trim();
  const range = resolveDateRange(spec, now);
  if (DATE_ONLY.test(raw)) {
    const fromDay = range.from ? range.from.slice(0, 10) : null;
    const toDay = range.to ? range.to.slice(0, 10) : null;
    return (!fromDay || raw >= fromDay) && (!toDay || raw <= toDay);
  }
  const t = Date.parse(raw.replace(' ', 'T'));
  if (Number.isNaN(t)) return false;
  return (!range.from || t >= Date.parse(range.from)) && (!range.to || t <= Date.parse(range.to));
}

function compareScalar(
  fact: unknown,
  comparator: Comparator,
  value: ConditionValue | undefined,
  now: Date,
): boolean {
  switch (comparator) {
    case 'equals':
      return norm(fact) === norm(first(value));
    case 'notEquals':
      return norm(fact) !== norm(first(value));
    case 'contains':
      return !isBlank(fact) && norm(fact).includes(norm(value));
    case 'notContains':
      return isBlank(fact) || !norm(fact).includes(norm(value));
    case 'startsWith':
      return !isBlank(fact) && norm(fact).startsWith(norm(value));
    case 'endsWith':
      return !isBlank(fact) && norm(fact).endsWith(norm(value));
    case 'in':
      return inList(fact, asList(value));
    case 'notIn':
      return !inList(fact, asList(value));
    case 'isEmpty':
      return isBlank(fact);
    case 'isNotEmpty':
      return !isBlank(fact);
    case 'between': {
      const [lo, hi] = asList(value).map(toNumber);
      const n = toNumber(fact);
      return n !== null && lo != null && hi != null && n >= lo && n <= hi;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const n = toNumber(fact);
      const v = toNumber(first(value));
      if (n === null || v === null) return false;
      if (comparator === 'gt') return n > v;
      if (comparator === 'gte') return n >= v;
      if (comparator === 'lt') return n < v;
      return n <= v;
    }
    case 'dateIs':
      return matchesDateSpec(fact, value, now);
  }
}

const NEGATIVE: ReadonlySet<Comparator> = new Set(['notEquals', 'notContains', 'notIn', 'isEmpty']);

export function evaluateCondition(condition: Condition, facts: Facts, now: Date = new Date()): boolean {
  // Own keys only: a rule naming "constructor" or "__proto__" reads an empty fact, never the prototype.
  const fact = Object.hasOwn(facts, condition.field) ? facts[condition.field] : undefined;
  if (Array.isArray(fact)) {
    const items = fact as readonly (string | number | null)[];
    if (items.length === 0) return compareScalar(null, condition.comparator, condition.value, now);
    return NEGATIVE.has(condition.comparator)
      ? items.every((item) => compareScalar(item, condition.comparator, condition.value, now))
      : items.some((item) => compareScalar(item, condition.comparator, condition.value, now));
  }
  return compareScalar(fact, condition.comparator, condition.value, now);
}

/** An empty list means "applies to all". */
export function evaluateConditions(
  conditions: readonly ConditionNode[] | null | undefined,
  facts: Facts,
  match: MatchMode = 'All',
  now: Date = new Date(),
): boolean {
  if (!conditions || conditions.length === 0) return true;
  const one = (node: ConditionNode): boolean =>
    isConditionGroup(node)
      ? evaluateConditions(node.conditions, facts, node.group, now)
      : evaluateCondition(node, facts, now);
  return match === 'All' ? conditions.every(one) : conditions.some(one);
}

const isValue = (v: unknown): v is ConditionValue | undefined =>
  v === undefined ||
  v === null ||
  ['string', 'number', 'boolean'].includes(typeof v) ||
  (Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === 'string' || typeof x === 'number'));

function parseCondition(raw: unknown): Condition | string {
  if (!raw || typeof raw !== 'object') return 'a condition must be an object';
  const { field, comparator, value } = raw as Record<string, unknown>;
  if (typeof field !== 'string' || field.length < 1 || field.length > 100) return 'a condition needs a field';
  if (typeof comparator !== 'string' || !(COMPARATORS as readonly string[]).includes(comparator))
    return 'a condition has an unknown comparator';
  if (!isValue(value)) return 'a condition value must be text, a number, yes or no, or a list of those';
  if (typeof value === 'string' && value.length > 2000) return 'a condition value is too long';
  if (comparator === 'dateIs' && !parseDateSpec(String(first(value) ?? '')))
    return 'a date condition is not a known date range';
  return value === undefined
    ? { field, comparator: comparator as Comparator }
    : { field, comparator: comparator as Comparator, value };
}

/**
 * Reads a stored or submitted condition list. Returns the list, or a sentence saying what is wrong
 * with it (for a log or a developer; an app words its own message for the screen).
 */
export function parseConditions(raw: unknown): ConditionNode[] | string {
  if (!Array.isArray(raw)) return 'conditions must be a list';
  const out: ConditionNode[] = [];
  let count = 0;
  for (const node of raw) {
    if (node && typeof node === 'object' && 'group' in node) {
      const { group, conditions } = node as Record<string, unknown>;
      if (typeof group !== 'string' || !(MATCH_MODES as readonly string[]).includes(group))
        return 'a group must be All or Any';
      if (!Array.isArray(conditions) || conditions.length === 0)
        return 'a group needs at least one condition';
      const inner: Condition[] = [];
      for (const item of conditions) {
        if (item && typeof item === 'object' && 'group' in item) return 'a group cannot hold another group';
        const parsed = parseCondition(item);
        if (typeof parsed === 'string') return parsed;
        inner.push(parsed);
      }
      count += inner.length;
      out.push({ group: group as MatchMode, conditions: inner });
    } else {
      const parsed = parseCondition(node);
      if (typeof parsed === 'string') return parsed;
      count += 1;
      out.push(parsed);
    }
    if (count > MAX_CONDITIONS) return `a rule holds at most ${MAX_CONDITIONS} conditions`;
  }
  return out;
}
