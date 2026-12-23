/**
 * Rule-condition evaluation shared by allocation and putaway algorithms, workflows,
 * job-type conditions and wave filters (BUILD_PLAN F5 `evaluateConditions`).
 *
 * Facts are a flat record: `{ client: "c1", sku: ["A","B"], orderQuantity: 4, ... }`.
 * Array-valued facts match when ANY element matches (e.g. "SKU equals A").
 * The literal value "Empty" in `in` / `notIn` lists matches null / "".
 *
 * Rule conditions are evaluated by the shared workflow engine (`@kitstak/workflow/conditions`,
 * CORE-15), which took its comparators from this file. The grid filter grammar below is the
 * WMS's own and stays here.
 */
import {
  type ConditionValue,
  type FilterCondition,
  type RuleCondition,
  type RuleConditionNode,
} from '@/lib/domain-types';
import { parseDateSpec, resolveDateRange } from '@/server/query/date-presets';

import {
  evaluateCondition as evaluateOne,
  evaluateConditions as evaluateList,
  matchesDateSpec as matchesDate,
  type Facts,
} from '@kitstak/workflow/conditions';

export type { FactValue, Facts } from '@kitstak/workflow/conditions';

const isBlank = (v: unknown): boolean => v === null || v === undefined || v === '';
const norm = (v: unknown): string => (isBlank(v) ? '' : String(v).toLowerCase());
const asList = (v: ConditionValue): (string | number)[] =>
  Array.isArray(v) ? v : v === null || typeof v === 'boolean' ? [String(v)] : [v];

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

/**
 * Relative date comparator ("Expiry Date is Within Next 30 Days"). The spec resolves against
 * the evaluation time, so a saved rule never goes stale. Date-only facts ("2026-12-01") compare
 * by calendar day; timestamps compare by instant.
 */
export function matchesDateSpec(fact: unknown, value: ConditionValue, now: Date = new Date()): boolean {
  return matchesDate(fact, value, now);
}

export function evaluateCondition(condition: RuleCondition, facts: Facts): boolean {
  return evaluateOne(condition, facts);
}

/** One condition, or a nested AND/OR group of conditions (workflows). */
export function evaluateConditionNode(node: RuleConditionNode, facts: Facts): boolean {
  return evaluateList([node], facts);
}

/** `[]` means "Applied to all". Items may be nested groups (`{ group, conditions }`). */
export function evaluateConditions(
  conditions: readonly RuleConditionNode[] | null | undefined,
  facts: Facts,
  match: 'All' | 'Any' = 'All',
): boolean {
  return evaluateList(conditions, facts, match);
}

/** Evaluates a grid-grammar filter clause (job-type conditions, wave filters). */
export function evaluateFilter(filter: FilterCondition, facts: Facts, now: Date = new Date()): boolean {
  const fact = facts[filter.field];
  const value = filter.value;
  switch (filter.op) {
    case 'in':
      return evaluateCondition({ field: filter.field, comparator: 'in', value }, facts);
    case 'nin':
      return evaluateCondition({ field: filter.field, comparator: 'notIn', value }, facts);
    case 'eq':
      return evaluateCondition({ field: filter.field, comparator: 'equals', value }, facts);
    case 'ct':
      return evaluateCondition({ field: filter.field, comparator: 'contains', value }, facts);
    case 'sw':
      return evaluateCondition({ field: filter.field, comparator: 'startsWith', value }, facts);
    case 'ew':
      return evaluateCondition({ field: filter.field, comparator: 'endsWith', value }, facts);
    case 'ex':
      return evaluateCondition({ field: filter.field, comparator: 'notContains', value }, facts);
    case 'empty':
      return value === false ? !isBlank(fact) : isBlank(fact);
    case 'bool':
      return (
        norm(fact) === norm(value) ||
        (value === true && fact === 1) ||
        (value === false && (fact === 0 || isBlank(fact)))
      );
    case 'rng': {
      const [lo, hi] = typeof value === 'string' ? value.split('..') : asList(value).map(String);
      const n = toNumber(fact);
      if (n === null) return false;
      const loN = lo === undefined || lo === '' ? -Infinity : Number(lo);
      const hiN = hi === undefined || hi === '' ? Infinity : Number(hi);
      return n >= loN && n <= hiN;
    }
    case 'date': {
      if (isBlank(fact) || typeof value !== 'string') return false;
      const spec = parseDateSpec(value);
      const t = Date.parse(String(fact));
      if (!spec || Number.isNaN(t)) return false;
      const range = resolveDateRange(spec, now);
      return (!range.from || t >= Date.parse(range.from)) && (!range.to || t <= Date.parse(range.to));
    }
  }
}

export function evaluateFilters(
  filters: readonly FilterCondition[] | null | undefined,
  facts: Facts,
  now?: Date,
): boolean {
  return !filters || filters.every((f) => evaluateFilter(f, facts, now));
}
