/**
 * What the Automations page offers a workspace, by the apps it has (UX-08). A workspace with Projects
 * alone is offered no recipe that reads the CRM or the WMS and no "other apps" tab, and an old link to
 * that tab opens the rules. Pure: the page draws what these return.
 */
import { RECIPE_CATEGORIES, type Recipe, type RecipeCategory } from './catalog';

export interface WorkspaceApps {
  readonly crm: boolean;
  readonly wms: boolean;
}

const TABS = ['rules', 'recipes', 'apps', 'history'] as const;
export type AutomationsTab = (typeof TABS)[number];

export const hasOtherApps = (apps: WorkspaceApps): boolean => apps.crm || apps.wms;

/** The tab an address opens. */
export function automationsTab(param: string | null | undefined, apps: WorkspaceApps): AutomationsTab {
  const tab = TABS.find((value) => value === param) ?? 'rules';
  return tab === 'apps' && !hasOtherApps(apps) ? 'rules' : tab;
}

/** The recipes whose app, if they need one, is in the workspace. */
export function offeredRecipes(recipes: readonly Recipe[], apps: WorkspaceApps): readonly Recipe[] {
  return recipes.filter((recipe) => !recipe.needs || apps[recipe.needs]);
}

/** The recipe filters that lead to at least one offered recipe. */
export function offeredCategories(
  recipes: readonly Recipe[],
  apps: WorkspaceApps,
): readonly RecipeCategory[] {
  const offered = offeredRecipes(recipes, apps);
  return RECIPE_CATEGORIES.filter((category) =>
    offered.some((recipe) => recipe.categories.includes(category)),
  );
}
