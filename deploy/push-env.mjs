/**
 * Pushes every environment variable to the Vercel projects (portal, crm, wms, projects, crew,
 * ledger and, once it is listed in deploy/secrets.env, pulse) via the Vercel CLI.
 *
 * KitStak Crew and KitStak Ledger launched as paid modules on 2026-12-02 and are pushed like Pulse.
 * Their origins come from URL_CREW and URL_LEDGER (default https://crew.kitstak.app and
 * https://ledger.kitstak.app) and their Vercel projects from PROJECT_CREW and PROJECT_LEDGER
 * (default crew and ledger). Every app gets NEXT_PUBLIC_CREW_URL and NEXT_PUBLIC_LEDGER_URL and
 * trusts both origins. On the two projects this script also sets CREW_DB_GUARD / LEDGER_DB_GUARD,
 * HEALTH_TOKEN (kept in deploy/secrets.env as CREW_LEDGER_HEALTH_TOKEN, made on the first run;
 * an older PREVIEW_HEALTH_TOKEN is reused) and removes KITSTAK_PREVIEW_ORGS, which nothing reads
 * any more. Before the first push after launch, grant every former preview org:
 * `node deploy/grant-preview-orgs.mjs` (docs/DEPLOYMENT.md, "Launch Crew and Ledger").
 *
 * KitStak Pulse is the fifth project. It is pushed only when BOTH `URL_PULSE` (for example
 * https://pulse.kitstak.app) and `PROJECT_PULSE` (the Vercel project name) are in
 * deploy/secrets.env, so this script keeps working before that project exists. When they are
 * set, the other four apps also get `NEXT_PUBLIC_PULSE_URL` and trust the Pulse origin.
 * This script never creates a Vercel project: create it in the dashboard first
 * (docs/DEPLOYMENT.md, "KitStak Pulse").
 * Prereqs: `npm i -g vercel`, `vercel login`, and deploy/secrets.env filled in.
 * Usage: node deploy/push-env.mjs   (from the repo root)
 *
 * Idempotent: removes an existing var before re-adding, for each of
 * production/preview/development.
 *
 * Targets (F-118, deploy/env-targets.mjs). Every entry is `[key, value, kind]`. Only a PUBLIC entry
 * (a public URL, a NEXT_PUBLIC_ value that is not a secret, a flag) reaches preview and development.
 * A PRODUCTION entry is a live setting that is not a secret and goes to production only. Every other
 * entry, one with no kind included, is a secret: production only, always with --sensitive. Previews
 * never get a production secret. They get a database and a sign in secret only from separate keys in
 * deploy/secrets.env: PREVIEW_DATABASE_URL (DATABASE_URL), PREVIEW_DIRECT_URL (DIRECT_URL and the
 * CRM's DATABASE_URL_UNPOOLED) and PREVIEW_BETTER_AUTH_SECRET (BETTER_AUTH_SECRET), pushed to preview
 * with --sensitive. Without one, preview gets a stand in so every app still builds: a database URL
 * that can never connect, or a sign in secret made at random for this run and never printed. A
 * preview then has no database (docs/DEPLOYMENT.md, "Preview deployments"). Development gets no secret at all: Vercel cannot store one as sensitive there.
 * The script refuses to push, before any Vercel call, when a preview value equals a production
 * secret or names the production Supabase project. PREVIEW_HEALTH_TOKEN is an older name for the
 * production Crew and Ledger health token, not a preview value.
 *
 * Signup and billing (docs/billing/GO-LIVE.md). The portal is the only app that talks to Stripe
 * and runs the billing mail job, so these go to the portal project only, and only when they are in
 * deploy/secrets.env: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PORTAL_CONFIGURATION_ID,
 * STRIPE_AUTOMATIC_TAX, CRON_SECRET, EMAIL_PROVIDER, RESEND_API_KEY, EMAIL_FROM, EMAIL_REPLY_TO,
 * GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET,
 * MICROSOFT_TENANT_ID, NEXT_PUBLIC_SITE_URL, NEXT_PUBLIC_TERMS_URL, NEXT_PUBLIC_PRIVACY_URL.
 * These go to the production target ONLY and are removed from preview and development, so a
 * preview build can never charge a card or send real mail. Values are never printed.
 *
 * Platform mail (packages/mail). RESEND_API_KEY, EMAIL_FROM and EMAIL_REPLY_TO also go to the
 * CRM, WMS, Projects and Pulse projects (production only, when in deploy/secrets.env): invites
 * sent from those apps leave at once, and WMS sends password resets, welcome emails and report
 * links through Resend whenever a company has no SMTP server of its own. EMAIL_CUSTOMER_SENDS and
 * EMAIL_CUSTOMER_ALLOWLIST go with them: customer mail is held until EMAIL_CUSTOMER_SENDS=on.
 *
 * ENTITLEMENTS_DEV_ALLOW_ALL stays `1` in every product project until entitlements are enforced
 * (docs/architecture/ENTITLEMENT_ACTIVATION.md, T-27). `PREVIEW_ENFORCE_ENTITLEMENTS=1` in
 * deploy/secrets.env removes it from the preview and development targets only and keeps `1` in
 * production. `ENFORCE_ENTITLEMENTS=1` removes it everywhere, production included. The run prints
 * which targets enforce. To change only that one variable, without pushing anything else, use
 * `node deploy/entitlement-switch.mjs` (a dry run unless --apply is given).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PREVIEW_TARGETS,
  allowAllEntry,
  enforcementSummary,
  productProjects,
  PRODUCTION,
  PUBLIC,
  SECRET,
  TARGETS,
  checkPreviewListing,
  makeStandIns,
  parseEnvLs,
  planTargets,
  plannedKeys,
  previewLeaks,
  previewNotice,
  pushOrder,
  removalsFor,
} from './env-targets.mjs';

const ROOT = process.cwd();
const SECRETS_PATH = path.join(ROOT, 'deploy', 'secrets.env');

const SUPABASE_REF = 'uvrcwgyzbtcujcbdwjom';

function parseEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function fail(msg) {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}

if (!existsSync(SECRETS_PATH)) fail('deploy/secrets.env not found. Run from the repo root.');
{
  // Crew and Ledger answer a detailed /api/health only with this token. Made once and kept.
  const first = parseEnvFile(SECRETS_PATH);
  if (!first.CREW_LEDGER_HEALTH_TOKEN && !first.PREVIEW_HEALTH_TOKEN) {
    appendFileSync(
      SECRETS_PATH,
      `\n# Crew and Ledger health check token (made by push-env.mjs)\nCREW_LEDGER_HEALTH_TOKEN=${randomBytes(32).toString('base64url')}\n`,
    );
  }
}
const s = parseEnvFile(SECRETS_PATH);
const HEALTH_TOKEN = s.CREW_LEDGER_HEALTH_TOKEN || s.PREVIEW_HEALTH_TOKEN;
if (!s.DB_PASSWORD || s.DB_PASSWORD.includes('PASTE_')) fail('Fill in DB_PASSWORD in deploy/secrets.env');
if (!s.SUPABASE_SERVICE_ROLE_KEY || s.SUPABASE_SERVICE_ROLE_KEY.includes('PASTE_'))
  fail('Fill in SUPABASE_SERVICE_ROLE_KEY in deploy/secrets.env');
for (const k of ['BETTER_AUTH_SECRET', 'WEBHOOK_KDF_SECRET', 'INTEGRATION_KEY'])
  if (!s[k]) fail(`${k} missing from deploy/secrets.env`);
const { BETTER_AUTH_SECRET, WEBHOOK_KDF_SECRET, INTEGRATION_KEY } = s;
// Key rotation (F-118, docs/DEPLOYMENT.md "Rotating WEBHOOK_KDF_SECRET and INTEGRATION_KEY"): while
// WEBHOOK_KDF_SECRET_PREVIOUS or INTEGRATION_KEY_PREVIOUS is in deploy/secrets.env it is pushed to
// production only, so the CRM and WMS still read values under the old key. When the line is gone
// the script leaves production as it is: remove the variable there by hand (vercel env rm).
for (const k of ['WEBHOOK_KDF_SECRET', 'INTEGRATION_KEY'])
  if (s[`${k}_PREVIOUS`] && s[`${k}_PREVIOUS`] === s[k])
    fail(`${k}_PREVIOUS is the same as ${k} in deploy/secrets.env: it must hold the old value.`);
const previousKey = (k) => (s[k] ? [[k, s[k], SECRET]] : []);

const pooled = `postgres://postgres.${SUPABASE_REF}:${s.DB_PASSWORD}@aws-1-us-west-1.pooler.supabase.com:6543/postgres`;
const direct = `postgres://postgres.${SUPABASE_REF}:${s.DB_PASSWORD}@aws-1-us-west-1.pooler.supabase.com:5432/postgres`; // session mode: the db.<ref> direct host is IPv6-only
if (!s.URL_PROJECTS || !s.PROJECT_PROJECTS)
  fail(
    'Add URL_PROJECTS (e.g. https://projects.kitstak.app) and PROJECT_PROJECTS (the Vercel project name, e.g. projects) to deploy/secrets.env',
  );
if (Boolean(s.URL_PULSE) !== Boolean(s.PROJECT_PULSE))
  fail(
    'Set both URL_PULSE (e.g. https://pulse.kitstak.app) and PROJECT_PULSE (the Vercel project name), or neither, in deploy/secrets.env',
  );
const withPulse = Boolean(s.URL_PULSE && s.PROJECT_PULSE);
const URL_CREW = s.URL_CREW || 'https://crew.kitstak.app';
const URL_LEDGER = s.URL_LEDGER || 'https://ledger.kitstak.app';
const PROJECT_CREW = s.PROJECT_CREW || 'crew';
const PROJECT_LEDGER = s.PROJECT_LEDGER || 'ledger';
const urls = {
  portal: s.URL_PORTAL,
  crm: s.URL_CRM,
  wms: s.URL_WMS,
  projects: s.URL_PROJECTS,
  pulse: withPulse ? s.URL_PULSE : null,
  crew: URL_CREW,
  ledger: URL_LEDGER,
};
/** Extra entries for the four sibling apps once Pulse is deployed. */
const pulseUrlVar = withPulse ? [['NEXT_PUBLIC_PULSE_URL', urls.pulse, PUBLIC]] : [];
const pulseOrigin = withPulse ? [urls.pulse] : [];
/** Crew and Ledger (launched 2026-12-02): every app links to them and trusts them for the shared sign in. */
const crewLedgerUrlVars = [
  ['NEXT_PUBLIC_CREW_URL', urls.crew, PUBLIC],
  ['NEXT_PUBLIC_LEDGER_URL', urls.ledger, PUBLIC],
];
const crewLedgerOrigins = [urls.crew, urls.ledger];
const LEGACY = [
  'https://portal-kitstakllc.vercel.app',
  'https://crm-kitstakllc.vercel.app',
  'https://wms-kitstakllc.vercel.app',
  'https://projects-kitstakllc.vercel.app',
  ...(withPulse ? ['https://pulse-kitstakllc.vercel.app'] : []),
];
const trusted = (...own) => [...own, ...LEGACY].join(',');
const COOKIE_DOMAIN = '.kitstak.app';
const scope = s.VERCEL_TEAM ? ['--scope', s.VERCEL_TEAM] : [];

/**
 * The allow-all switch (T-27): `1` on every target, `1` in production only
 * (PREVIEW_ENFORCE_ENTITLEMENTS=1), or removed everywhere (ENFORCE_ENTITLEMENTS=1).
 */
const allowAllVar = [allowAllEntry(s)];

/** A variable that is pushed only when deploy/secrets.env has it. With no kind it is a secret. */
const optional = (key, kind = SECRET) => (s[key] ? [[key, s[key], kind]] : []);

if (s.STRIPE_SECRET_KEY && !s.STRIPE_WEBHOOK_SECRET)
  fail(
    'STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is not. Billing stays off without both (docs/billing/GO-LIVE.md step 8).',
  );
if (s.STRIPE_SECRET_KEY && !/^(sk|rk)_(live|test)_/.test(s.STRIPE_SECRET_KEY))
  fail('STRIPE_SECRET_KEY in deploy/secrets.env does not look like a Stripe secret key.');
if (s.RESEND_API_KEY && !s.EMAIL_FROM)
  fail('RESEND_API_KEY is set but EMAIL_FROM is not. Resend needs a sender address on a verified domain.');
if (Boolean(s.GOOGLE_CLIENT_ID) !== Boolean(s.GOOGLE_CLIENT_SECRET))
  fail('Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither.');
if (Boolean(s.MICROSOFT_CLIENT_ID) !== Boolean(s.MICROSOFT_CLIENT_SECRET))
  fail('Set both MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET, or neither.');

/** Platform mail for every product app (packages/mail). Production target only. */
const platformMail = [
  ...optional('RESEND_API_KEY', SECRET),
  ...optional('EMAIL_FROM', PRODUCTION),
  ...optional('EMAIL_REPLY_TO', PRODUCTION),
  // Customer mail (invoices, statements, reminders, client reports, trial and payment mail) is held
  // until this is on. Account and team mail always goes.
  ...optional('EMAIL_CUSTOMER_SENDS', PRODUCTION),
  ...optional('EMAIL_CUSTOMER_ALLOWLIST', PRODUCTION),
];

/** Signup and billing, portal only. Payment, mail and sign in secrets: production target only. */
const portalBilling = [
  ...optional('STRIPE_SECRET_KEY', SECRET),
  ...optional('STRIPE_WEBHOOK_SECRET', SECRET),
  ...optional('STRIPE_PORTAL_CONFIGURATION_ID', PRODUCTION),
  ...optional('STRIPE_AUTOMATIC_TAX', PRODUCTION),
  // Vercel Cron sends it to /api/billing/jobs/tick every minute. Without it the route answers 503.
  ...optional('CRON_SECRET', SECRET),
  ...optional('EMAIL_PROVIDER', PRODUCTION),
  ...platformMail,
  ...optional('GOOGLE_CLIENT_ID', PRODUCTION),
  ...optional('GOOGLE_CLIENT_SECRET', SECRET),
  ...optional('MICROSOFT_CLIENT_ID', PRODUCTION),
  ...optional('MICROSOFT_CLIENT_SECRET', SECRET),
  ...optional('MICROSOFT_TENANT_ID', PRODUCTION),
  ...optional('NEXT_PUBLIC_SITE_URL', PUBLIC),
  ...optional('NEXT_PUBLIC_TERMS_URL', PUBLIC),
  ...optional('NEXT_PUBLIC_PRIVACY_URL', PUBLIC),
];

/** Crew or Ledger: the shared variables, its database guard, the health token and no preview list. */
function crewLedgerPlan(app, guardFlag) {
  const siblings = [
    urls.portal,
    urls.crm,
    urls.wms,
    urls.projects,
    ...pulseOrigin,
    ...crewLedgerOrigins,
  ].filter((url) => url !== urls[app]);
  return [
    ['DATABASE_URL', pooled, SECRET],
    ['DIRECT_URL', direct, SECRET],
    ['BETTER_AUTH_SECRET', BETTER_AUTH_SECRET, SECRET],
    ['BETTER_AUTH_URL', urls[app], PUBLIC],
    ['NEXT_PUBLIC_APP_URL', urls[app], PUBLIC],
    ['NEXT_PUBLIC_PORTAL_URL', urls.portal, PUBLIC],
    ['NEXT_PUBLIC_CRM_URL', urls.crm, PUBLIC],
    ['NEXT_PUBLIC_WMS_URL', urls.wms, PUBLIC],
    ['NEXT_PUBLIC_PROJECTS_URL', urls.projects, PUBLIC],
    ...pulseUrlVar,
    ...crewLedgerUrlVars,
    ['TRUSTED_ORIGINS', trusted(...siblings), PUBLIC],
    ['AUTH_COOKIE_DOMAIN', COOKIE_DOMAIN, PUBLIC],
    // Production always runs workspace statements as crew_app or ledger_app; this keeps it on in preview builds too.
    [guardFlag, '1', PUBLIC],
    ['HEALTH_TOKEN', HEALTH_TOKEN, SECRET],
    // The preview list is retired: access follows core.entitlements like every other app.
    ['KITSTAK_PREVIEW_ORGS', null, PUBLIC],
    ...allowAllVar,
    ...platformMail,
    ...(s.CRON_SECRET ? [['CRON_SECRET', s.CRON_SECRET, SECRET]] : []),
  ];
}

/** [key, value, kind] per project. Kind PUBLIC reaches every target; anything else is production only. */
const PLANS = {
  [s.PROJECT_PORTAL]: [
    ['DATABASE_URL', pooled, SECRET],
    ['BETTER_AUTH_SECRET', BETTER_AUTH_SECRET, SECRET],
    ['BETTER_AUTH_URL', urls.portal, PUBLIC],
    ['NEXT_PUBLIC_APP_URL', urls.portal, PUBLIC],
    ['NEXT_PUBLIC_CRM_URL', urls.crm, PUBLIC],
    ['NEXT_PUBLIC_WMS_URL', urls.wms, PUBLIC],
    ['NEXT_PUBLIC_PROJECTS_URL', urls.projects, PUBLIC],
    ...pulseUrlVar,
    ...crewLedgerUrlVars,
    [
      'TRUSTED_ORIGINS',
      trusted(urls.crm, urls.wms, urls.projects, ...pulseOrigin, ...crewLedgerOrigins),
      PUBLIC,
    ],
    ['AUTH_COOKIE_DOMAIN', COOKIE_DOMAIN, PUBLIC],
    ...allowAllVar,
    ...portalBilling,
  ],
  [s.PROJECT_CRM]: [
    ['DATABASE_URL', pooled, SECRET],
    ['DATABASE_URL_UNPOOLED', direct, SECRET],
    ['BETTER_AUTH_SECRET', BETTER_AUTH_SECRET, SECRET],
    ['WEBHOOK_KDF_SECRET', WEBHOOK_KDF_SECRET, SECRET],
    ...previousKey('WEBHOOK_KDF_SECRET_PREVIOUS'),
    ['BETTER_AUTH_URL', urls.crm, PUBLIC],
    ['NEXT_PUBLIC_APP_URL', urls.crm, PUBLIC],
    ['NEXT_PUBLIC_PORTAL_URL', urls.portal, PUBLIC],
    ['NEXT_PUBLIC_WMS_URL', urls.wms, PUBLIC],
    ['NEXT_PUBLIC_PROJECTS_URL', urls.projects, PUBLIC],
    ...pulseUrlVar,
    ...crewLedgerUrlVars,
    [
      'TRUSTED_ORIGINS',
      trusted(urls.portal, urls.wms, urls.projects, ...pulseOrigin, ...crewLedgerOrigins),
      PUBLIC,
    ],
    ['AUTH_COOKIE_DOMAIN', COOKIE_DOMAIN, PUBLIC],
    ...allowAllVar,
    ...platformMail,
  ],
  [s.PROJECT_WMS]: [
    ['DATABASE_URL', pooled, SECRET],
    ['DIRECT_URL', direct, SECRET],
    ['BETTER_AUTH_SECRET', BETTER_AUTH_SECRET, SECRET],
    ['INTEGRATION_KEY', INTEGRATION_KEY, SECRET],
    ...previousKey('INTEGRATION_KEY_PREVIOUS'),
    ['SUPABASE_SERVICE_ROLE_KEY', s.SUPABASE_SERVICE_ROLE_KEY, SECRET],
    ['SUPABASE_URL', `https://${SUPABASE_REF}.supabase.co`, PRODUCTION],
    ['BETTER_AUTH_URL', urls.wms, PUBLIC],
    ['NEXT_PUBLIC_PORTAL_URL', urls.portal, PUBLIC],
    ['NEXT_PUBLIC_CRM_URL', urls.crm, PUBLIC],
    ['NEXT_PUBLIC_WMS_URL', urls.wms, PUBLIC],
    ['NEXT_PUBLIC_PROJECTS_URL', urls.projects, PUBLIC],
    ...pulseUrlVar,
    ...crewLedgerUrlVars,
    [
      'TRUSTED_ORIGINS',
      trusted(urls.portal, urls.crm, urls.projects, ...pulseOrigin, ...crewLedgerOrigins),
      PUBLIC,
    ],
    ['AUTH_COOKIE_DOMAIN', COOKIE_DOMAIN, PUBLIC],
    ...allowAllVar,
    ...platformMail,
  ],
  // KitStak Projects (Root Directory apps/projects). Reads CRM/WMS through the shared database;
  // WMS data is offered only to the org that owns the single-tenant WMS install.
  [s.PROJECT_PROJECTS]: [
    ['DATABASE_URL', pooled, SECRET],
    ['DIRECT_URL', direct, SECRET],
    ['BETTER_AUTH_SECRET', BETTER_AUTH_SECRET, SECRET],
    ['BETTER_AUTH_URL', urls.projects, PUBLIC],
    ['NEXT_PUBLIC_APP_URL', urls.projects, PUBLIC],
    ['NEXT_PUBLIC_PORTAL_URL', urls.portal, PUBLIC],
    ['NEXT_PUBLIC_CRM_URL', urls.crm, PUBLIC],
    ['NEXT_PUBLIC_WMS_URL', urls.wms, PUBLIC],
    ...pulseUrlVar,
    ...crewLedgerUrlVars,
    [
      'TRUSTED_ORIGINS',
      trusted(urls.portal, urls.crm, urls.wms, ...pulseOrigin, ...crewLedgerOrigins),
      PUBLIC,
    ],
    ['AUTH_COOKIE_DOMAIN', COOKIE_DOMAIN, PUBLIC],
    ['WMS_PLATFORM_ORG_SLUG', s.WMS_PLATFORM_ORG_SLUG || 'kitstak', PUBLIC],
    ...allowAllVar,
    ...platformMail,
    // Vercel Cron authenticates with this (drains CRM/WMS events into Projects automations).
    ...(s.CRON_SECRET ? [['CRON_SECRET', s.CRON_SECRET, SECRET]] : []),
    // Attachments go to Vercel Blob when set (else stored in the database).
    ...(s.BLOB_READ_WRITE_TOKEN ? [['BLOB_READ_WRITE_TOKEN', s.BLOB_READ_WRITE_TOKEN, SECRET]] : []),
  ],
  // KitStak Pulse (Root Directory apps/pulse). Reads CRM, WMS and Projects through the shared
  // database and works with none of them. Its API is same origin only, so the sibling origins
  // are trusted for the shared sign-in, not for cross-origin API calls.
  ...(withPulse
    ? {
        [s.PROJECT_PULSE]: [
          ['DATABASE_URL', pooled, SECRET],
          ['DIRECT_URL', direct, SECRET],
          ['BETTER_AUTH_SECRET', BETTER_AUTH_SECRET, SECRET],
          ['BETTER_AUTH_URL', urls.pulse, PUBLIC],
          ['NEXT_PUBLIC_APP_URL', urls.pulse, PUBLIC],
          ['NEXT_PUBLIC_PULSE_URL', urls.pulse, PUBLIC],
          ['NEXT_PUBLIC_PORTAL_URL', urls.portal, PUBLIC],
          ['NEXT_PUBLIC_CRM_URL', urls.crm, PUBLIC],
          ['NEXT_PUBLIC_WMS_URL', urls.wms, PUBLIC],
          ['NEXT_PUBLIC_PROJECTS_URL', urls.projects, PUBLIC],
          ...crewLedgerUrlVars,
          [
            'TRUSTED_ORIGINS',
            trusted(urls.portal, urls.crm, urls.wms, urls.projects, ...crewLedgerOrigins),
            PUBLIC,
          ],
          ['AUTH_COOKIE_DOMAIN', COOKIE_DOMAIN, PUBLIC],
          // Same posture as the other apps until billing is enforced (docs/billing/GO-LIVE.md step 11).
          ...allowAllVar,
          ...platformMail,
          // Vercel Cron authenticates with this. Without it the three Pulse crons answer 503:
          // sibling sync and alerts then run only while someone has Pulse open.
          ...(s.CRON_SECRET ? [['CRON_SECRET', s.CRON_SECRET, SECRET]] : []),
        ],
      }
    : {}),
  // KitStak Crew and KitStak Ledger (Root Directories apps/crew and apps/ledger). Treated like
  // Pulse since the launch on 2026-12-02, with the same ENTITLEMENTS_DEV_ALLOW_ALL posture.
  [PROJECT_CREW]: crewLedgerPlan('crew', 'CREW_DB_GUARD'),
  [PROJECT_LEDGER]: crewLedgerPlan('ledger', 'LEDGER_DB_GUARD'),
};
// deploy/entitlement-switch.mjs changes the switch on the same projects; the two lists must agree.
let switchProjects;
try {
  switchProjects = productProjects(s);
} catch (error) {
  fail(error.message);
}
if (Object.keys(PLANS).join(',') !== switchProjects.join(','))
  fail('The project list in push-env.mjs and productProjects in deploy/env-targets.mjs differ.');
if (!withPulse)
  console.log('\n(KitStak Pulse skipped: URL_PULSE and PROJECT_PULSE are not in deploy/secrets.env.)');
console.log(`\n${enforcementSummary(s)}`);
console.log(
  `Crew: ${PROJECT_CREW} at ${urls.crew}. Ledger: ${PROJECT_LEDGER} at ${urls.ledger}. KITSTAK_PREVIEW_ORGS is removed from both.`,
);
if (!s.STRIPE_SECRET_KEY)
  console.log(
    'No STRIPE_SECRET_KEY in deploy/secrets.env: billing stays off in production (it fails closed).',
  );
else
  console.log(
    `Stripe key found: ${/^(sk|rk)_live_/.test(s.STRIPE_SECRET_KEY) ? 'LIVE mode' : 'TEST mode (screens will say "Test mode")'}.`,
  );
if (!s.RESEND_API_KEY)
  console.log('No RESEND_API_KEY in deploy/secrets.env: emails stay queued in production.');
if (!s.CRON_SECRET)
  console.log('No CRON_SECRET in deploy/secrets.env: the billing job answers 503 in production.');
// Made once per run, so every preview gets the same stand in sign in secret.
const standIns = makeStandIns();
const notice = previewNotice(s);
if (notice) console.log(notice);

// Refuse before any Vercel call when a preview value is a production secret or names the
// production database, so a copy and paste into PREVIEW_DATABASE_URL never reaches a preview.
const leaks = previewLeaks(PLANS, s, [SUPABASE_REF, s.DB_PASSWORD], standIns);
if (leaks.length > 0)
  fail(
    `Nothing was pushed. A preview must not get production access:\n  ${leaks.join('\n  ')}\nGive previews their own database and sign in secret in deploy/secrets.env.`,
  );

function vercel(args, opts = {}) {
  return execFileSync('vercel', args, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: true,
    ...opts,
  });
}

/** Runs the Vercel CLI and returns stdout and stderr together: `env ls` prints its table to either. */
function vercelOutput(args, opts = {}) {
  const run = spawnSync('vercel', args, { encoding: 'utf8', shell: true, ...opts });
  if (run.status !== 0) throw new Error(`vercel ${args.slice(0, 2).join(' ')} failed`);
  return `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
}

/** The variable names one target of a linked project holds, from `vercel env ls`. */
function listKeys(project, cwd, target) {
  try {
    return parseEnvLs(vercelOutput(['env', 'ls', target, ...scope], { cwd }));
  } catch {
    return fail(`Could not list ${target} on ${project} (vercel env ls failed). Nothing more was pushed.`);
  }
}

/** Removes one variable that `vercel env ls` listed. Any failure is real, so the run stops. */
function remove(project, cwd, key, target) {
  try {
    vercel(['env', 'rm', key, target, '--yes', ...scope], { cwd });
  } catch {
    fail(
      `Could not remove ${key} from ${target} on ${project} (vercel env rm failed). Fix that and run again: the push stopped here.`,
    );
  }
}

const links = {};
for (const [project, vars] of Object.entries(PLANS)) {
  const cwd = path.join(ROOT, 'deploy', '.link', project);
  links[project] = cwd;
  mkdirSync(cwd, { recursive: true });
  console.log(`\n── ${project} ──`);
  vercel(['link', '--yes', '--project', project, ...scope], { cwd });
  const planned = vars.flatMap((entry) =>
    planTargets(entry, s, standIns).map((t) => ({ key: entry[0], ...t })),
  );
  // Remove what is there: every planned variable on its target, and every secret ever pushed from
  // preview and development whether or not this run plans it. Then add back only what is planned.
  // pushOrder does preview and development first and production one key at a time, so a failure
  // part way never leaves production without its database URL or sign in secret.
  const listed = Object.fromEntries(TARGETS.map((target) => [target, listKeys(project, cwd, target)]));
  for (const { key, target, value } of planned)
    // A null value, or a target this variable is not meant for, stays removed.
    if (value === null) process.stdout.write(`  ${key} -> ${target} (not set)\n`);
  for (const step of pushOrder(removalsFor(vars, listed), planned)) {
    if (step.op === 'rm') {
      remove(project, cwd, step.key, step.target);
      continue;
    }
    const flags = step.sensitive ? ['--sensitive'] : [];
    vercel(['env', 'add', step.key, step.target, ...flags, ...scope], { cwd, input: step.value });
    process.stdout.write(`  ${step.key} -> ${step.target}${step.sensitive ? ' (sensitive)' : ''}\n`);
  }
}

// Check what Vercel now holds on preview and development, whoever put it there: this script, the
// Supabase integration or a team Shared Environment Variable. Key names only, never values.
console.log('\nChecking preview and development on every project ...');
const problems = [];
const notes = [];
for (const [project, vars] of Object.entries(PLANS))
  for (const target of PREVIEW_TARGETS) {
    let output;
    try {
      output = vercelOutput(['env', 'ls', target, ...scope], { cwd: links[project] });
    } catch {
      problems.push(`${project} (${target}): vercel env ls failed, so nothing was checked.`);
      continue;
    }
    const check = checkPreviewListing({
      project,
      target,
      listed: parseEnvLs(output),
      planned: plannedKeys(vars, target, s, standIns),
    });
    problems.push(...check.problems);
    notes.push(...check.notes);
  }
if (notes.length > 0) console.log(`  ${notes.join('\n  ')}`);
if (problems.length > 0)
  fail(
    `Preview or development holds variables this script did not plan:\n  ${problems.join('\n  ')}\nRemove them in Vercel (project Settings, Environment Variables). If the Supabase integration or a team Shared Environment Variable adds them, limit it to Production. Then run this script again.`,
  );
console.log('Preview and development hold only the planned variables: no production secret.');
console.log(
  '\n✓ All environment variables pushed. Now redeploy each project, Crew and Ledger included (Deployments -> … -> Redeploy).',
);
