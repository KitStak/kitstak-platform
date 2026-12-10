/**
 * Launch step for KitStak Crew and KitStak Ledger (2026-12-02): gives every organization that was
 * in the preview a manual grant for `crew` and `ledger`, so nobody who used them is locked out when
 * access starts to follow core.entitlements. Run it BEFORE the deploy that ships the launch.
 *
 * The orgs come from KITSTAK_PREVIEW_ORGS in deploy/secrets.env (org ids, comma separated), or
 * from the ids given on the command line. Each grant runs the entitlements CLI against the
 * production database through deploy/with-prod-db.mjs, so the address is never printed:
 *   pnpm --filter @kitstak/entitlements grant grant <org id> crew
 * A manual grant is never billed and never changed by trials, checkout or webhooks. Running this
 * twice is safe: a grant is an upsert. It ends with `grant list` for each org.
 *
 * Usage (from the repo root):
 *   node deploy/grant-preview-orgs.mjs --dry-run     show what would be granted, change nothing
 *   node deploy/grant-preview-orgs.mjs               grant crew and ledger to every preview org
 *   node deploy/grant-preview-orgs.mjs <id> [<id>]   grant to these org ids only
 * Set KITSTAK_SECRETS to the file's full path to run from another checkout.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const MODULES = ['crew', 'ledger'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOT = process.cwd();
const SECRETS_PATH = process.env.KITSTAK_SECRETS ?? path.join(ROOT, 'deploy', 'secrets.env');

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function previewOrgsFromSecrets() {
  if (!existsSync(SECRETS_PATH))
    fail(`${SECRETS_PATH} not found. Run from the repo root or set KITSTAK_SECRETS.`);
  for (const line of readFileSync(SECRETS_PATH, 'utf8').split(/\r?\n/)) {
    const match = /^KITSTAK_PREVIEW_ORGS=(.*)$/.exec(line.trim());
    if (match) return match[1].split(',');
  }
  return [];
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const given = args.filter((arg) => arg !== '--dry-run');
const ids = [
  ...new Set(
    (given.length > 0 ? given : previewOrgsFromSecrets())
      .map((id) => id.trim().toLowerCase())
      .filter(Boolean),
  ),
];
const bad = ids.filter((id) => !UUID.test(id));
if (bad.length > 0)
  fail(`These are not org ids (uuids): ${bad.join(', ')}. KITSTAK_PREVIEW_ORGS holds ids, never slugs.`);
if (ids.length === 0)
  fail(
    'No preview orgs: KITSTAK_PREVIEW_ORGS is empty or missing in deploy/secrets.env, and no ids were given.',
  );

console.log(
  `${ids.length} organization(s) get ${MODULES.join(' and ')}${dryRun ? ' (dry run, nothing changes)' : ''}:`,
);
for (const id of ids) console.log(`  ${id}`);
if (dryRun) process.exit(0);

function run(...cliArgs) {
  const result = spawnSync(
    process.execPath,
    [
      path.join(ROOT, 'deploy', 'with-prod-db.mjs'),
      'pnpm',
      '--filter',
      '@kitstak/entitlements',
      'grant',
      ...cliArgs,
    ],
    {
      stdio: 'inherit',
      env: process.env,
    },
  );
  if (result.status !== 0)
    fail(
      `The entitlements CLI stopped on "grant ${cliArgs.join(' ')}". Nothing after it ran; fix it and run this again.`,
    );
}

for (const id of ids) {
  for (const module of MODULES) run('grant', id, module);
  run('list', id);
}
console.log(
  '\n✓ Every preview organization has Crew and Ledger. Now push the environment (node deploy/push-env.mjs) and redeploy.',
);
