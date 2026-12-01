/** The apps a person may name on an API token: the ones the plan includes, and the preview apps the organization opened. */
import 'server-only';
import { openedPreviewApps } from '@kitstak/db/preview-apps';
import { TOKEN_APPS, type TokenApp } from '@/features/api-tokens/token-model';
import { db } from '@/server/db';
import { getOrgModuleStates } from '@/server/entitlements';

export async function tokenAppsFor(orgId: string): Promise<TokenApp[]> {
  const [{ modules }, preview] = await Promise.all([
    getOrgModuleStates(orgId),
    // A preview app that cannot be looked up is not offered. The other apps' tokens do not depend on it.
    openedPreviewApps(db, orgId).catch((error: unknown) => {
      console.error('[portal] openedPreviewApps failed', error);
      return [];
    }),
  ]);
  const offered = new Set<string>([...modules.filter((m) => m.entitled).map((m) => m.module), ...preview]);
  return TOKEN_APPS.filter((app) => offered.has(app));
}
