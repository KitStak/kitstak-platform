/**
 * Manual entitlement CLI. A manual grant is never billed and is never changed by trials, checkout
 * or webhooks (docs/billing/SPEC.md P16). A revoke sticks the same way, also while a subscription
 * still bills the app, until staff grant or release the app (TR-16). Release hands the app back to
 * billing: it reads locked until the next trial or billing write.
 *
 * Usage (from the repo root; DATABASE_URL must point at the core database):
 *   pnpm --filter @kitstak/entitlements grant grant <org-slug> <crm|wms|projects|pulse|crew|ledger>
 *   pnpm --filter @kitstak/entitlements grant revoke <org-slug> <crm|wms|projects|pulse|crew|ledger>
 *   pnpm --filter @kitstak/entitlements grant release <org-slug> <crm|wms|projects|pulse|crew|ledger>
 *   pnpm --filter @kitstak/entitlements grant list <org-slug>
 *
 * The organization can also be named by its id (a uuid), which is what deploy/grant-preview-orgs.mjs
 * passes for the orgs that were in the Crew and Ledger preview.
 *
 * Grants, revokes and releases are written with source 'manual'.
 */
import { eq } from 'drizzle-orm';
import { createPgClient, schema } from '@kitstak/db/client-pg';
import { grantModule, releaseModule, revokeModule } from '../src/grant';
import { MODULES, isModule, type Module } from '../src/modules';
import { getEntitlements, moduleAccess } from '../src/read';

const USAGE = `Usage:
  grant <org-slug or org id> <${MODULES.join('|')}>
  revoke <org-slug or org id> <${MODULES.join('|')}>
  release <org-slug or org id> <${MODULES.join('|')}>
  list <org-slug or org id>`;

const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACCESS_LABEL = { full: 'ENTITLED', read_only: 'VIEW ONLY', locked: 'BLOCKED' } as const;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseModule(raw: string | undefined): Module {
  if (!raw || !isModule(raw))
    fail(`Unknown module '${raw ?? ''}'. Expected one of: ${MODULES.join(', ')}.\n${USAGE}`);
  return raw;
}

async function main(): Promise<void> {
  const [action, slug, moduleArg] = process.argv.slice(2);
  if (!action || !slug || !['grant', 'revoke', 'release', 'list'].includes(action)) fail(USAGE);

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    fail('DATABASE_URL is required (e.g. postgres://postgres:postgres@127.0.0.1:5544/kitstak).');

  const client = createPgClient(connectionString, { applicationName: 'kitstak-entitlements-cli', max: 1 });
  try {
    const orgs = await client.db
      .select({ id: schema.organization.id, name: schema.organization.name })
      .from(schema.organization)
      .where(
        ORG_ID.test(slug)
          ? eq(schema.organization.id, slug.toLowerCase())
          : eq(schema.organization.slug, slug),
      )
      .limit(1);
    const org = orgs[0];
    if (!org) fail(`No organization with ${ORG_ID.test(slug) ? 'id' : 'slug'} '${slug}'.`);

    if (action === 'list') {
      const snapshot = await getEntitlements(client.db, org.id);
      process.stdout.write(`Entitlements for ${org.name} (${slug}, ${org.id}):\n`);
      for (const module of MODULES) {
        const entry = snapshot[module];
        const line = entry
          ? `${entry.status} (source ${entry.source}${
              entry.periodEnd ? `, period end ${entry.periodEnd.toISOString()}` : ''
            }) → ${ACCESS_LABEL[moduleAccess(entry)]}`
          : 'no row → BLOCKED';
        process.stdout.write(`  ${module.padEnd(8)} ${line}\n`);
      }
      return;
    }

    const module = parseModule(moduleArg);
    if (action === 'grant') {
      await grantModule(client.db, org.id, module, 'manual');
      process.stdout.write(`Granted ${module} to ${org.name} (${slug}) [source manual].\n`);
    } else if (action === 'revoke') {
      await revokeModule(client.db, org.id, module, 'manual');
      process.stdout.write(
        `Revoked ${module} from ${org.name} (${slug}) [source manual]. Billing leaves it locked until you grant or release it.\n`,
      );
    } else if (await releaseModule(client.db, org.id, module)) {
      process.stdout.write(
        `Released ${module} for ${org.name} (${slug}): locked until the next trial or billing change.\n`,
      );
    } else {
      process.stdout.write(
        `Nothing to release: ${module} for ${org.name} (${slug}) follows billing already.\n`,
      );
    }
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
