/**
 * Crew and Ledger are preview apps: they have no row in `core.entitlements`, and the list of orgs that
 * may use them is only in those two apps' environment. A workspace that opened one has its settings row
 * there, so that is how Portal knows which of them a person may name on an API token. It opens nothing:
 * each app still checks its own preview list for every request.
 */
import { sql } from 'drizzle-orm';
import { isUuid, queryFirst, type Executor } from './programs/executor';

export const PREVIEW_TOKEN_APPS = ['crew', 'ledger'] as const;
export type PreviewTokenApp = (typeof PREVIEW_TOKEN_APPS)[number];

const SETTINGS = { crew: 'crew.settings', ledger: 'ledger.settings' } as const satisfies Record<PreviewTokenApp, string>;

/** The preview apps this organization opened. Empty when their tables are not in this database. */
export async function openedPreviewApps(db: Executor, orgId: string): Promise<PreviewTokenApp[]> {
  if (!isUuid(orgId)) return [];
  const opened: PreviewTokenApp[] = [];
  for (const app of PREVIEW_TOKEN_APPS) {
    const table = SETTINGS[app];
    const there = await queryFirst<{ ok: boolean }>(db, sql`SELECT to_regclass(${table}) IS NOT NULL AS ok`);
    if (there?.ok !== true) continue;
    const row = await queryFirst<{ ok: boolean }>(db, sql`SELECT EXISTS (SELECT 1 FROM ${sql.raw(table)} WHERE org_id = CAST(${orgId} AS uuid)) AS ok`);
    if (row?.ok === true) opened.push(app);
  }
  return opened;
}
