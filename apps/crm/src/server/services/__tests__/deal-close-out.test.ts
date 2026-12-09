/**
 * A won or lost deal leaves the pipeline (fix F-12). Pure rules:
 *  - moving the stage to won sets the close probability to 100% (lost: 0%) and names the Closed group;
 *  - a probability typed in the same change, or a deal already closed, is left alone;
 *  - an account's Pipeline value sums open deals only.
 * Before, a won deal kept 80% and its 17,614 forecast, stayed under "This quarter", and still
 * counted in the account's Pipeline value.
 */
import { describe, expect, it } from 'vitest';
import { computeItemValues, type ComputeColumn, type ComputeItem } from '../computed';
import { dealCloseOut } from '../deal-close-out';
import { DEAL_STAGE_LABELS } from '../templates/crm';

const stage = { key: 'stage', type: 'status' as const, settings: DEAL_STAGE_LABELS };
const probability = { key: 'probability', type: 'number' as const, settings: {} };
const dealColumns = [
  stage,
  probability,
  { key: 'deal_value', type: 'currency' as const, settings: { currency: 'USD' } },
];

describe('dealCloseOut', () => {
  it('a won deal goes to 100% and to Closed won', () => {
    const out = dealCloseOut(
      dealColumns,
      { stage: { labelId: 'negotiation' }, probability: 80 },
      { stage: { labelId: 'won' } },
    );
    expect(out?.values).toEqual({ probability: 100 });
    expect(out?.groupTitle?.test('Closed won')).toBe(true);
    expect(out?.groupTitle?.test('This quarter')).toBe(false);
  });

  it('a lost deal goes to 0% and to Closed lost', () => {
    const out = dealCloseOut(dealColumns, { stage: { labelId: 'proposal' } }, { stage: { labelId: 'lost' } });
    expect(out?.values).toEqual({ probability: 0 });
    expect(out?.groupTitle?.test('Closed lost')).toBe(true);
  });

  it('keeps a typed probability, and does nothing for open stages or a deal already won', () => {
    expect(dealCloseOut(dealColumns, {}, { stage: { labelId: 'won' }, probability: 90 })?.values).toEqual({});
    expect(dealCloseOut(dealColumns, {}, { stage: { labelId: 'proposal' } })).toBeNull();
    expect(
      dealCloseOut(dealColumns, { stage: { labelId: 'won' } }, { stage: { labelId: 'won' } }),
    ).toBeNull();
    expect(dealCloseOut(dealColumns, {}, { probability: 50 })).toBeNull();
    expect(dealCloseOut([stage], {}, { stage: { labelId: 'won' } })?.values).toEqual({});
  });
});

describe('the account Pipeline value', () => {
  const at = new Date('2026-12-01T00:00:00Z');
  const item = (id: string, boardId: string, values: Record<string, unknown>): ComputeItem => ({
    id,
    boardId,
    name: id,
    values,
    createdAt: at,
    updatedAt: at,
    createdBy: null,
    updatedBy: null,
  });
  const pipeline: ComputeColumn = {
    key: 'pipeline_value',
    type: 'mirror',
    settings: {
      connectColumnKey: 'deals',
      mirroredColumnKeys: { 'deals-board': 'deal_value' },
      aggregate: 'sum',
    },
  };
  const deals = [
    item('open', 'deals-board', {
      stage: { labelId: 'proposal' },
      deal_value: { amount: 10_000, currency: 'USD' },
    }),
    item('won', 'deals-board', {
      stage: { labelId: 'won' },
      deal_value: { amount: 22_017.5, currency: 'USD' },
    }),
    item('lost', 'deals-board', {
      stage: { labelId: 'lost' },
      deal_value: { amount: 5_000, currency: 'USD' },
    }),
  ];
  const account = item('acct', 'accounts-board', {});
  const options = {
    linked: new Map([['acct', new Map([['deals', deals]])]]),
    foreignColumns: new Map([['deals-board', dealColumns as ComputeColumn[]]]),
  };

  it('sums open deals only', () => {
    const values = computeItemValues(account, [pipeline], options) as Record<string, { display: string }>;
    expect(values.pipeline_value?.display).toBe('10000');
  });

  it('other sums still count every linked deal', () => {
    const total: ComputeColumn = { ...pipeline, key: 'all_deals' };
    const values = computeItemValues(account, [total], options) as Record<string, { display: string }>;
    expect(values.all_deals?.display).toBe('37017.5');
  });
});
