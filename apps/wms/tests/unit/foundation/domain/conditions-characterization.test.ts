/**
 * What the rule condition evaluator answers today, recorded before it moved onto the shared
 * workflow engine (CORE-15). Every comparator against every fact and value below, plus groups,
 * grid filters and relative dates. A change in any answer is a change in which orders a saved
 * rule blocks, which bins putaway picks and which jobs a wave takes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  evaluateCondition,
  evaluateConditionNode,
  evaluateConditions,
  evaluateFilter,
  evaluateFilters,
  matchesDateSpec,
  type Facts,
} from '@/server/domain/conditions';
import type { RuleConditionNode } from '@/lib/domain-types';
import { GRID_FILTER_OPS, RULE_COMPARATORS } from '@/lib/enums';

const NOW = new Date('2026-12-15T12:00:00Z');

const FACTS: Facts = {
  text: 'Apex Outdoor',
  lower: 'apex outdoor',
  empty: '',
  none: null,
  zero: 0,
  qty: 12,
  decimal: 2.5,
  numeric: '40',
  yes: true,
  no: false,
  day: '2026-12-20',
  past: '2026-12-01',
  stamp: '2026-12-14T08:00:00Z',
  spaced: '2026-12-15 09:30:00',
  skus: ['A-1', 'B-2', null],
  one: ['A-1'],
  nothing: [],
};
const FIELDS = [...Object.keys(FACTS), 'missing'];

const VALUES = [
  'apex outdoor',
  'apex',
  'OUTDOOR',
  '',
  null,
  true,
  false,
  0,
  12,
  '12',
  2.5,
  40,
  'A-1',
  ['A-1', 'Z-9'],
  ['Empty'],
  ['empty', 'B-2'],
  [10, 20],
  ['2026-12-01', '2026-12-31'],
  [],
  'today',
  'last7d',
  'withinNext7d',
  'withinPast30d',
  'ahead3d',
  'before10d',
  'tue',
  'custom:2026-12-14..2026-12-20',
  'custom:..2026-12-05',
  'not a date',
] as const;

const bits = (answers: boolean[]): string => answers.map((answer) => (answer ? '1' : '0')).join('');

describe('rule conditions as recorded', () => {
  // Relative dates ("last 7 days") read the clock, so the recorded answers hold only at one moment.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('answers every comparator, fact and value the same as before', () => {
    const table: Record<string, string> = {};
    for (const comparator of RULE_COMPARATORS)
      table[comparator] = FIELDS.map((field) =>
        bits(VALUES.map((value) => evaluateCondition({ field, comparator, value: value as never }, FACTS))),
      ).join(' ');
    expect(table).toMatchSnapshot();
  });

  it('reads relative dates against a given moment the same as before', () => {
    const table: Record<string, string> = {};
    for (const field of ['day', 'past', 'stamp', 'spaced', 'none', 'text'])
      table[field] = bits(VALUES.map((value) => matchesDateSpec(FACTS[field], value as never, NOW)));
    expect(table).toMatchSnapshot();
  });

  it('joins lists and groups the same as before', () => {
    const a = { field: 'text', comparator: 'contains', value: 'apex' } as const;
    const b = { field: 'qty', comparator: 'gt', value: 100 } as const;
    const c: RuleConditionNode = { field: 'skus', comparator: 'in', value: ['B-2'] };
    const d = { field: 'none', comparator: 'isNotEmpty', value: null } as const;
    const lists: RuleConditionNode[][] = [
      [],
      [a],
      [b],
      [a, b],
      [a, c],
      [b, d],
      [a, { group: 'Any' as const, conditions: [b, c] }],
      [b, { group: 'All' as const, conditions: [a, c] }],
      [
        { group: 'All' as const, conditions: [a, b] },
        { group: 'Any' as const, conditions: [b, d] },
      ],
    ];
    expect({
      all: bits(lists.map((list) => evaluateConditions(list, FACTS, 'All'))),
      any: bits(lists.map((list) => evaluateConditions(list, FACTS, 'Any'))),
      byDefault: bits(lists.map((list) => evaluateConditions(list, FACTS))),
      nothing: bits([evaluateConditions(null, FACTS), evaluateConditions(undefined, FACTS, 'Any')]),
      node: bits(
        ([a, b, { group: 'Any' as const, conditions: [b, c] }] as RuleConditionNode[]).map((node) =>
          evaluateConditionNode(node, FACTS),
        ),
      ),
    }).toMatchSnapshot();
  });

  it('answers every grid filter the same as before', () => {
    const values = [
      'apex',
      'A-1',
      ['A-1'],
      '',
      true,
      false,
      '10..20',
      '..5',
      '13..',
      [10, 20],
      'last7d',
      'today',
      12,
      null,
    ];
    const table: Record<string, string> = {};
    for (const op of GRID_FILTER_OPS)
      table[op] = FIELDS.map((field) =>
        bits(
          values.map((value) => evaluateFilter({ field, op, value: value as never, label: '' }, FACTS, NOW)),
        ),
      ).join(' ');
    expect(table).toMatchSnapshot();
    expect(
      bits([
        evaluateFilters(null, FACTS),
        evaluateFilters([], FACTS),
        evaluateFilters([{ field: 'text', op: 'ct', value: 'apex', label: '' }], FACTS),
        evaluateFilters(
          [
            { field: 'text', op: 'ct', value: 'apex', label: '' },
            { field: 'qty', op: 'rng', value: '100..', label: '' },
          ],
          FACTS,
        ),
      ]),
    ).toBe('1110');
  });

  it('reads a stored condition with no value as the empty value', () => {
    const bare = (comparator: 'in' | 'notIn') => ({ field: 'f', comparator }) as unknown as RuleConditionNode;
    expect(evaluateConditions([bare('in')], { f: '' })).toBe(true);
    expect(evaluateConditions([bare('in')], { f: 'x' })).toBe(false);
    expect(evaluateConditions([bare('notIn')], { f: '' })).toBe(false);
    expect(evaluateConditions([bare('notIn')], { f: 'x' })).toBe(true);
  });
});
