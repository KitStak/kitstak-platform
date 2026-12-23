import { describe, expect, it } from 'vitest';
import { RECORD_TRIGGER_RECIPES, recipesFor } from './record-trigger-types';

describe('the recipes a workspace is offered (UX-08)', () => {
  it('leaves out every recipe whose app is not in the workspace', () => {
    const crmOnly = recipesFor({ crm: true, wms: false }, RECORD_TRIGGER_RECIPES);
    expect(crmOnly.length).toBeGreaterThan(0);
    expect(crmOnly.every((recipe) => recipe.app === 'crm')).toBe(true);
    const wmsOnly = recipesFor({ crm: false, wms: true }, RECORD_TRIGGER_RECIPES);
    expect(wmsOnly.length).toBeGreaterThan(0);
    expect(wmsOnly.every((recipe) => recipe.app === 'wms')).toBe(true);
  });

  it('offers a workspace with both apps the whole library, and one with neither nothing', () => {
    expect(recipesFor({ crm: true, wms: true }, RECORD_TRIGGER_RECIPES)).toEqual(RECORD_TRIGGER_RECIPES);
    expect(recipesFor({ crm: false, wms: false }, RECORD_TRIGGER_RECIPES)).toEqual([]);
  });
});
