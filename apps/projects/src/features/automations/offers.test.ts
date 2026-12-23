import { describe, expect, it } from 'vitest';
import { RECIPE_CATEGORIES, RECIPES } from './catalog';
import { automationsTab, offeredCategories, offeredRecipes } from './offers';

const ALONE = { crm: false, wms: false };
const BOTH = { crm: true, wms: true };

describe('what Automations offers by the apps of the workspace (UX-08)', () => {
  it('opens the rules for a link to the other apps tab when there is no other app', () => {
    expect(automationsTab('apps', ALONE)).toBe('rules');
    expect(automationsTab('apps', { crm: true, wms: false })).toBe('apps');
    expect(automationsTab('apps', { crm: false, wms: true })).toBe('apps');
  });

  it('keeps every other tab, and opens the rules for an unknown one', () => {
    for (const tab of ['rules', 'recipes', 'history']) expect(automationsTab(tab, ALONE)).toBe(tab);
    expect(automationsTab('nope', BOTH)).toBe('rules');
    expect(automationsTab(null, BOTH)).toBe('rules');
  });

  it('offers only recipes whose app is in the workspace', () => {
    expect(offeredRecipes(RECIPES, BOTH)).toEqual(RECIPES);
    expect(RECIPES.some((recipe) => recipe.needs)).toBe(true);
    expect(offeredRecipes(RECIPES, ALONE).some((recipe) => recipe.needs)).toBe(false);
    expect(offeredRecipes(RECIPES, { crm: true, wms: false }).some((recipe) => recipe.needs === 'wms')).toBe(
      false,
    );
  });

  it('offers a recipe filter only where it leads to a recipe', () => {
    expect(offeredCategories(RECIPES, BOTH)).toEqual(RECIPE_CATEGORIES);
    expect(offeredCategories(RECIPES, { crm: true, wms: false })).toContain('CRM and WMS');
    expect(offeredCategories(RECIPES, ALONE)).toEqual(
      RECIPE_CATEGORIES.filter((category) => category !== 'CRM and WMS'),
    );
  });
});
