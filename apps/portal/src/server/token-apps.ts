/**
 * The apps a person may name on an API token: the ones the plan includes. Crew and Ledger are
 * billed modules since 2026-12-02, so they follow the plan like every other app.
 */
import 'server-only';
import { TOKEN_APPS, type TokenApp } from '@/features/api-tokens/token-model';
import { getOrgModuleStates } from '@/server/entitlements';

export async function tokenAppsFor(orgId: string): Promise<TokenApp[]> {
  const { modules } = await getOrgModuleStates(orgId);
  const offered = new Set<string>(modules.filter((m) => m.entitled).map((m) => m.module));
  return TOKEN_APPS.filter((app) => offered.has(app));
}
