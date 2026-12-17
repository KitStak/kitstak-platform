/** Check the standalone SQL projection against the exact Core rule when running in the monorepo. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import postgres from 'postgres';
import { readableApps } from '../src/db.js';

const admin = process.env.KITSTAK_MCP_TEST_ADMIN_URL;
const core = new URL('../../../packages/entitlements/', import.meta.url);
const installed = existsSync(new URL('node_modules/drizzle-orm', core));

it(
  'matches Core read access across all statuses, sources, dates and organization switches',
  { skip: !admin ? 'No test database' : !installed && 'Workspace dependencies absent' },
  async () => {
    // Only tests load the workspace. The standalone build does not depend on pnpm.
    const { moduleAccess } = await import(new URL('src/read.ts', core).href);
    const { siblingShows } = await import(new URL('src/sibling.ts', core).href);
    const sql = postgres(admin!, { max: 1 });
    const org = randomUUID();
    const now = new Date();
    const rollback = new Error('Discard test workspace');
    try {
      await sql.begin(async (tx) => {
        await tx`INSERT INTO core.organization (id,name,slug,created_at) VALUES (${org},'MCP test',${org},now())`;
        for (const app of ['crm', 'wms', 'projects']) {
          assert.equal((await readableApps(tx, org)).has(app), false);
          for (const status of ['active', 'trialing', 'past_due', 'canceled']) {
            for (const source of ['stripe', 'manual', 'trial']) {
              for (const days of [null, -40, -1, 2]) {
                const periodEnd = days === null ? null : new Date(now.getTime() + days * 86_400_000);
                await tx`INSERT INTO core.entitlements (org_id,module,status,source,current_period_end)
                    VALUES (${org},${app},${status},${source},${periodEnd})
                    ON CONFLICT (org_id,module) DO UPDATE SET status=excluded.status,
                    source=excluded.source,current_period_end=excluded.current_period_end`;
                const level = moduleAccess({ status, source, periodEnd, seats: null }, now);
                assert.equal((await readableApps(tx, org)).has(app), siblingShows(level));
                await tx`INSERT INTO core.capability_settings (org_id,capability,enabled)
                    VALUES (${org},${app + '.app'},false)`;
                assert.equal((await readableApps(tx, org)).has(app), false);
                await tx`DELETE FROM core.capability_settings WHERE org_id=${org}`;
              }
            }
          }
        }
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    } finally {
      await sql.end();
    }
  },
);
