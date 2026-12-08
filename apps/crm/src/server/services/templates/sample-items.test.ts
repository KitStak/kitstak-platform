/**
 * F-46 (KS-06): installing the CRM with sample data gave deals with no owner and no value, so the
 * pipeline read $0 and every card was unassigned.
 */
import { describe, expect, it } from 'vitest';
import { currencyValueSchema, peopleValueSchema } from '@/server/db/schema/cell-values';
import { CRM_WORKSPACE_TEMPLATE_IDS, DEALS_TEMPLATE, findTemplate } from './crm';
import { sampleItemValues } from './instantiate';

const USER = '00000000-0000-4000-8000-000000000002';

describe('sample rows', () => {
  it('every sample deal has a real deal value', () => {
    const samples = DEALS_TEMPLATE.sampleItems ?? [];
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) {
      const value = currencyValueSchema.parse(sample.values?.deal_value);
      expect(value.amount).toBeGreaterThan(0);
    }
  });

  it('a sample row with no owner is owned by the person who installed it', () => {
    const sample = DEALS_TEMPLATE.sampleItems![0]!;
    const values = sampleItemValues(DEALS_TEMPLATE, sample, USER);
    expect(peopleValueSchema.parse(values.owner)).toEqual({ ids: [USER] });
    // The other values are kept as they are.
    expect(values.stage).toEqual(sample.values?.stage);
  });

  it('every CRM workspace board with an Owner column gives its sample rows an owner', () => {
    for (const id of CRM_WORKSPACE_TEMPLATE_IDS) {
      const template = findTemplate(id)!;
      const hasOwner = template.columns.some((column) => column.key === 'owner' && column.type === 'people');
      for (const sample of template.sampleItems ?? []) {
        const values = sampleItemValues(template, sample, USER);
        if (hasOwner) expect(values.owner).toEqual({ ids: [USER] });
        else expect(values.owner).toBeUndefined();
      }
    }
  });

  it('keeps an owner the template set, and sets none without a person', () => {
    const sample = {
      name: 'Set',
      group: 'g',
      values: { owner: { ids: ['00000000-0000-4000-8000-000000000009'] } },
    };
    expect(sampleItemValues(DEALS_TEMPLATE, sample, USER).owner).toEqual({
      ids: ['00000000-0000-4000-8000-000000000009'],
    });
    expect(sampleItemValues(DEALS_TEMPLATE, DEALS_TEMPLATE.sampleItems![0]!, null).owner).toBeUndefined();
  });
});
