/**
 * Pushes the environment of the two preview apps, Crew and Ledger, to their Vercel projects.
 * Touches no other project. Production target only: Vercel preview builds of these apps get no
 * database address. Values come from deploy/secrets.env and are never printed.
 *
 * Differences from push-env.mjs, on purpose:
 *   * ENTITLEMENTS_DEV_ALLOW_ALL is never set here, and the script stops if a project has it: it
 *     would open a preview app to every organization.
 *   * `vercel env add --force` replaces a value in one step, so an interrupted run drops nothing.
 *   * No mail key, so nothing leaves while the apps are a preview.
 *   * KITSTAK_PREVIEW_ORGS (org ids, comma separated) is pushed only when deploy/secrets.env has it.
 *     Without it every organization is locked out.
 *   * The other apps get no NEXT_PUBLIC_CREW_URL or NEXT_PUBLIC_LEDGER_URL: that would show the two
 *     apps in every customer's app switcher.
 *
 * HEALTH_TOKEN is made once and kept in deploy/secrets.env as PREVIEW_HEALTH_TOKEN.
 *
 * Usage: node deploy/push-preview-env.mjs   (KITSTAK_SECRETS names the file when it is elsewhere)
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SECRETS_PATH = process.env.KITSTAK_SECRETS ?? path.join(ROOT, 'deploy', 'secrets.env');
const SUPABASE_REF = 'uvrcwgyzbtcujcbdwjom';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function readSecrets() {
  const out = {};
  for (const line of readFileSync(SECRETS_PATH, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) out[match[1]] = match[2].trim();
  }
  return out;
}

if (!existsSync(SECRETS_PATH)) fail(`${SECRETS_PATH} not found.`);
if (!readSecrets().PREVIEW_HEALTH_TOKEN) {
  appendFileSync(SECRETS_PATH, `\n# Crew and Ledger health check token (made by push-preview-env.mjs)\nPREVIEW_HEALTH_TOKEN=${randomBytes(32).toString('base64url')}\n`);
}
const s = readSecrets();
for (const key of ['DB_PASSWORD', 'BETTER_AUTH_SECRET', 'VERCEL_TEAM', 'URL_PORTAL', 'URL_CRM', 'URL_WMS', 'URL_PROJECTS', 'URL_PULSE']) if (!s[key]) fail(`${key} missing from deploy/secrets.env`);
const previewOrgs = (s.KITSTAK_PREVIEW_ORGS ?? '').split(',').map((id) => id.trim()).filter(Boolean);
if (previewOrgs.some((id) => !UUID.test(id))) fail('KITSTAK_PREVIEW_ORGS must hold org ids (uuids), never slugs.');

const password = encodeURIComponent(s.DB_PASSWORD);
const pooled = `postgres://postgres.${SUPABASE_REF}:${password}@aws-1-us-west-1.pooler.supabase.com:6543/postgres`;
const direct = `postgres://postgres.${SUPABASE_REF}:${password}@aws-1-us-west-1.pooler.supabase.com:5432/postgres`;
const urls = { portal: s.URL_PORTAL, crm: s.URL_CRM, wms: s.URL_WMS, projects: s.URL_PROJECTS, pulse: s.URL_PULSE, crew: 'https://crew.kitstak.app', ledger: 'https://ledger.kitstak.app' };

/** [key, value, sensitive] for one app. */
const planFor = (app, guardFlag) => [
  ['DATABASE_URL', pooled, true],
  ['DIRECT_URL', direct, true],
  ['BETTER_AUTH_SECRET', s.BETTER_AUTH_SECRET, true],
  ['BETTER_AUTH_URL', urls[app], false],
  ['NEXT_PUBLIC_APP_URL', urls[app], false],
  ...Object.entries(urls).map(([name, url]) => [`NEXT_PUBLIC_${name.toUpperCase()}_URL`, url, false]),
  ['TRUSTED_ORIGINS', Object.entries(urls).filter(([name]) => name !== app).map(([, url]) => url).join(','), false],
  ['AUTH_COOKIE_DOMAIN', '.kitstak.app', false],
  [guardFlag, '1', false],
  ['HEALTH_TOKEN', s.PREVIEW_HEALTH_TOKEN, true],
  ...(s.CRON_SECRET ? [['CRON_SECRET', s.CRON_SECRET, true]] : []),
  ...(previewOrgs.length > 0 ? [['KITSTAK_PREVIEW_ORGS', previewOrgs.join(','), false]] : []),
];
const PLANS = { crew: planFor('crew', 'CREW_DB_GUARD'), ledger: planFor('ledger', 'LEDGER_DB_GUARD') };

const scope = ['--scope', s.VERCEL_TEAM];
const vercel = (args, options = {}) => execFileSync('vercel', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], shell: true, ...options });

for (const [project, vars] of Object.entries(PLANS)) {
  const cwd = path.join(ROOT, 'deploy', '.link', project);
  mkdirSync(cwd, { recursive: true });
  vercel(['link', '--yes', '--project', project, ...scope], { cwd });
  const before = vercel(['env', 'ls', 'production', ...scope], { cwd });
  if (before.includes('ENTITLEMENTS_DEV_ALLOW_ALL')) fail(`${project} has ENTITLEMENTS_DEV_ALLOW_ALL, which opens it to every organization. Remove it first.`);
  console.log(`\n── ${project} (production) ──`);
  for (const [key, value, sensitive] of vars) {
    vercel(['env', 'add', key, 'production', '--force', ...(sensitive ? ['--sensitive'] : []), ...scope], { cwd, input: value });
    console.log(`  ${key}${sensitive ? ' (sensitive)' : ''}`);
  }
  const after = vercel(['env', 'ls', 'production', ...scope], { cwd });
  const missing = vars.map(([key]) => key).filter((key) => !after.includes(key));
  if (missing.length > 0) fail(`${project} is missing ${missing.join(', ')} after the push. Run this again.`);
}
console.log(`\n✓ Pushed. ${previewOrgs.length > 0 ? `${previewOrgs.length} organization(s) let in.` : 'No KITSTAK_PREVIEW_ORGS: every organization is locked out.'} Redeploy both projects.`);
