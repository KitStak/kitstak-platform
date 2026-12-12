/**
 * Which value each Vercel target gets from one deploy/push-env.mjs entry (F-118). Kept apart from
 * push-env.mjs so it can be tested without deploy/secrets.env or the Vercel CLI:
 * `node --test deploy/env-targets.test.mjs`.
 *
 * An entry is `[key, value, kind]`:
 * - PUBLIC: not a secret (a public URL, a NEXT_PUBLIC_ value, a flag). Every target gets it.
 * - PRODUCTION: not a secret, but a live setting (mail senders, Stripe and sign in ids). Production only.
 * - SECRET, or no kind at all: production only, stored with --sensitive. A preview gets its own value
 *   only from a separately named key in deploy/secrets.env (PREVIEW_KEYS), never the production one.
 *   While such a key is absent the preview gets a stand in (STAND_IN_KEYS) so every app still builds
 *   and boots: a database URL that can never connect, or a random sign in secret made for this run.
 *   Development never gets a secret: Vercel stores sensitive variables only for production and
 *   preview, and a readable copy is what this file exists to prevent.
 * A null value removes the variable from every target.
 *
 * So a new secret that nobody classified stays in production. Only an explicit PUBLIC reaches the
 * other targets.
 */
import { randomBytes } from 'node:crypto';

export const TARGETS = ['production', 'preview', 'development'];

export const PUBLIC = 'public';
export const PRODUCTION = 'production';
export const SECRET = 'secret';

/** The only secrets a preview gets, each read from its own key in deploy/secrets.env. */
export const PREVIEW_KEYS = {
  DATABASE_URL: 'PREVIEW_DATABASE_URL',
  DIRECT_URL: 'PREVIEW_DIRECT_URL',
  DATABASE_URL_UNPOOLED: 'PREVIEW_DIRECT_URL',
  BETTER_AUTH_SECRET: 'PREVIEW_BETTER_AUTH_SECRET',
};

/**
 * Not a secret: a URL every app's env.ts accepts (postgres://) that can never connect (.invalid
 * never resolves) and says why in the error it causes.
 */
export const NO_PREVIEW_DATABASE_URL =
  'postgres://no-preview-database:none@preview-has-no-database.invalid:5432/none';

/**
 * The secrets some app's src/server/env.ts requires to boot (DATABASE_URL, BETTER_AUTH_SECRET at
 * 32+ chars) and the CRM and WMS direct URL names. Every other secret is optional in every app and
 * stays absent from previews.
 */
export const STAND_IN_KEYS = ['DATABASE_URL', 'DIRECT_URL', 'DATABASE_URL_UNPOOLED', 'BETTER_AUTH_SECRET'];

/** Stand ins for one run. The sign in secret is new each run (64 characters) and never printed. */
export function makeStandIns(random = randomBytes) {
  return {
    DATABASE_URL: NO_PREVIEW_DATABASE_URL,
    DIRECT_URL: NO_PREVIEW_DATABASE_URL,
    DATABASE_URL_UNPOOLED: NO_PREVIEW_DATABASE_URL,
    BETTER_AUTH_SECRET: random(48).toString('base64url'),
  };
}

/** The `from` of a preview value this script made: the unreachable URL or the random secret. */
export const STAND_IN = 'a stand in';

/** The targets Vercel can store a sensitive variable for. A secret goes nowhere else. */
const SECRET_TARGETS = ['production', 'preview'];

/** The targets that must never hold a production secret. */
export const PREVIEW_TARGETS = ['preview', 'development'];

/**
 * Every secret this script has ever pushed or an app reads, Supabase integration names included.
 * push-env.mjs removes each one from preview and development on every project on every run, in the
 * plan or not, then adds back only the planned preview values. So a secret dropped from the plan, or
 * left behind by an older version of the script, never stays on a preview.
 */
export const SECRET_KEYS = [
  // Databases
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'DIRECT_URL',
  'PULSE_OWNER_DATABASE_URL',
  'CREW_OWNER_DATABASE_URL',
  'LEDGER_OWNER_DATABASE_URL',
  'POSTGRES_URL',
  'POSTGRES_URL_NON_POOLING',
  'POSTGRES_PRISMA_URL',
  'POSTGRES_PASSWORD',
  // Sign in and keys of our own
  'BETTER_AUTH_SECRET',
  'SESSION_SECRET',
  'WEBHOOK_KDF_SECRET',
  'WEBHOOK_KDF_SECRET_PREVIOUS',
  'INTEGRATION_KEY',
  'INTEGRATION_KEY_PREVIOUS',
  'LEDGER_INTEGRATION_KEY',
  'CREW_KIOSK_PRIVATE_KEY',
  'HEALTH_TOKEN',
  'CRON_SECRET',
  'BLOB_READ_WRITE_TOKEN',
  // Supabase
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_JWT_SECRET',
  'SUPABASE_ANON_KEY',
  // Payment, mail and sign in providers
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'BILLING_TEST_WEBHOOK_SECRET',
  'RESEND_API_KEY',
  'GOOGLE_CLIENT_SECRET',
  'MICROSOFT_CLIENT_SECRET',
  'QBO_CLIENT_SECRET',
  'QBO_WEBHOOK_VERIFIER',
  // Seed and provisioning passwords
  'SEED_PASSWORD',
  'BOOTSTRAP_SEED_PASSWORD',
  'PROVISION_PASSWORD',
  'TEAM1_ADMIN_PASSWORD',
];

/**
 * Name prefixes the Supabase integration for Vercel and team Shared Environment Variables add
 * outside this script. Never allowed on preview or development.
 */
export const FORBIDDEN_PREVIEW_PREFIXES = ['POSTGRES_', 'SUPABASE_'];

/**
 * The variable names in the output of `vercel env ls <target>`: the first column of each table row.
 * The header row ("name value environments created") and the CLI's own lines are not names.
 */
export function parseEnvLs(output) {
  const names = new Set();
  for (const line of (output ?? '').split(/\r?\n/)) {
    const first = line.trim().split(/\s+/)[0] ?? '';
    if (/^[A-Z][A-Z0-9_]*$/.test(first) && line.trim().length > first.length) names.add(first);
  }
  return [...names];
}

/**
 * The `[key, target]` pairs to remove from one project before adding, read from what `vercel env ls`
 * listed on each target, so `vercel env rm` only runs for a variable that is there and every failure
 * is a real error. On any target: every key the plan names. On preview and development also every
 * key in SECRET_KEYS, planned or not. Production keys the plan does not name are left alone.
 */
export function removalsFor(vars, listedByTarget) {
  const planKeys = new Set(vars.map(([key]) => key));
  const pairs = [];
  for (const target of TARGETS)
    for (const key of listedByTarget[target] ?? [])
      if (planKeys.has(key) || (PREVIEW_TARGETS.includes(target) && SECRET_KEYS.includes(key)))
        pairs.push([key, target]);
  return pairs;
}

/**
 * The order of one project's `vercel env` calls, so a run that stops part way can never leave
 * production without its settings. Preview and development go first, all removals then all adds:
 * a failure there has not touched production yet. Production goes last, one key at a time, each
 * removed and added back before the next is touched, so a failure loses at most that one key, as
 * the script did before F-118. `removals` comes from `removalsFor`; `planned` is the `{ key,
 * target, value, sensitive }` list from `planTargets`, where a null value means "leave removed".
 * Returns `{ op: 'rm' | 'add', key, target, ... }` steps; an add carries `value` and `sensitive`.
 */
export function pushOrder(removals, planned) {
  const steps = [];
  for (const target of PREVIEW_TARGETS) {
    for (const [key, t] of removals) if (t === target) steps.push({ op: 'rm', key, target });
    for (const p of planned) if (p.target === target && p.value !== null) steps.push({ op: 'add', ...p });
  }
  const prodRemovals = new Set(removals.filter(([, t]) => t === 'production').map(([key]) => key));
  for (const p of planned) {
    if (p.target !== 'production') continue;
    if (prodRemovals.delete(p.key)) steps.push({ op: 'rm', key: p.key, target: 'production' });
    if (p.value !== null) steps.push({ op: 'add', ...p });
  }
  for (const key of prodRemovals) steps.push({ op: 'rm', key, target: 'production' });
  return steps;
}

/** The keys one project's plan sets on one target this run. */
export function plannedKeys(vars, target, secrets, standIns = {}) {
  const keys = new Set();
  for (const entry of vars)
    for (const t of planTargets(entry, secrets, standIns))
      if (t.target === target && t.value !== null) keys.add(entry[0]);
  return keys;
}

/**
 * Checks what `vercel env ls` lists on a preview or development target against the plan. Problems
 * (the run fails): a listed key that was not planned for that target, any key with a forbidden
 * prefix, or a listing that shows none of the planned keys (it could not be read, so nothing was
 * checked). Notes (printed only): a planned key missing from the listing, which may be cut short or
 * paginated. Key names only.
 */
export function checkPreviewListing({ project, target, listed, planned }) {
  const problems = [];
  const notes = [];
  for (const key of listed) {
    if (FORBIDDEN_PREVIEW_PREFIXES.some((prefix) => key.startsWith(prefix)))
      problems.push(
        `${key} on ${project} (${target}): added outside this script, by the Supabase integration or a team Shared Environment Variable.`,
      );
    else if (!planned.has(key))
      problems.push(`${key} on ${project} (${target}): not put there by this script.`);
  }
  const missing = [...planned].filter((key) => !listed.includes(key));
  if (planned.size > 0 && missing.length === planned.size)
    problems.push(
      `${project} (${target}): the vercel env ls output shows none of the planned keys, so it could not be read and nothing was checked. Check \`vercel env ls ${target}\` by hand.`,
    );
  else
    for (const key of missing)
      notes.push(
        `${key} on ${project} (${target}): not in the listing; check \`vercel env ls ${target}\` by hand.`,
      );
  return { problems, notes };
}

/**
 * What one entry sets on each target, as `{ target, value, sensitive, from }`. A null value means
 * the variable is removed and not set again. `from` names where a preview secret came from: its
 * PREVIEW_ key or "a stand in".
 */
export function planTargets([key, value, kind], secrets, standIns = {}) {
  return TARGETS.map((target) => {
    if (value === null) return { target, value: null, sensitive: false };
    if (kind === PUBLIC) return { target, value, sensitive: false };
    if (kind === PRODUCTION)
      return { target, value: target === 'production' ? value : null, sensitive: false };
    // Everything else is a secret, an entry whose kind was left out included.
    if (target === 'production') return { target, value, sensitive: true };
    if (!SECRET_TARGETS.includes(target)) return { target, value: null, sensitive: true };
    const previewKey = PREVIEW_KEYS[key];
    if (previewKey && secrets[previewKey])
      return { target, value: secrets[previewKey], sensitive: true, from: previewKey };
    if (STAND_IN_KEYS.includes(key) && standIns[key])
      return { target, value: standIns[key], sensitive: true, from: STAND_IN };
    return { target, value: null, sensitive: true };
  });
}

/**
 * Preview values from PREVIEW_ keys that would give a preview production access: one equal to a
 * production secret in the plans or to a production marker (the production database password or
 * the Supabase project ref), or one that contains such a value of 12 characters or more (shorter
 * ones would match ordinary text). Stand ins are made by this script, so they are never checked: a
 * short password such as "none" can not block a run by matching the fixed stand in URL. One line per
 * problem, naming keys only, never values. An empty list means the push may go ahead.
 */
export function previewLeaks(plans, secrets, productionMarkers = [], standIns = {}) {
  const productionSecrets = new Set();
  const markers = productionMarkers.filter((marker) => typeof marker === 'string' && marker.length > 0);
  for (const vars of Object.values(plans))
    for (const entry of vars)
      for (const { target, value, sensitive } of planTargets(entry, secrets, standIns))
        if (target === 'production' && sensitive && value) productionSecrets.add(value);

  const problems = new Set();
  const found = (value, needle) => value === needle || (needle.length >= 12 && value.includes(needle));
  for (const [project, vars] of Object.entries(plans))
    for (const entry of vars)
      for (const { target, value, sensitive, from } of planTargets(entry, secrets, standIns)) {
        if (target === 'production' || !sensitive || !value || from === STAND_IN) continue;
        const where = `${from} (${entry[0]} on ${project}, ${target})`;
        if ([...productionSecrets].some((secret) => found(value, secret)))
          problems.add(`${where} contains a production secret.`);
        else if (markers.some((marker) => found(value, marker)))
          problems.add(`${where} names the production database (its password or project ref).`);
      }
  return [...problems];
}

/** The one allow-all switch every app gates with (`packages/entitlements/src/dev.ts`). */
export const ALLOW_ALL_KEY = 'ENTITLEMENTS_DEV_ALLOW_ALL';

/**
 * Which targets enforce entitlements, from deploy/secrets.env (T-27). `ENFORCE_ENTITLEMENTS=1`
 * enforces everywhere, production included. `PREVIEW_ENFORCE_ENTITLEMENTS=1` alone enforces in
 * preview and development and keeps every app open in production. Any other value is off.
 */
export function enforcementFor(secrets) {
  const production = secrets.ENFORCE_ENTITLEMENTS === '1';
  const preview = production || secrets.PREVIEW_ENFORCE_ENTITLEMENTS === '1';
  return { production, preview, development: preview };
}

/**
 * The push-env entry for the allow-all switch. Enforcing a target means the variable is absent
 * there: a null value removes it everywhere, a PRODUCTION entry keeps `1` in production only.
 */
export function allowAllEntry(secrets) {
  const enforced = enforcementFor(secrets);
  if (enforced.production) return [ALLOW_ALL_KEY, null, PUBLIC];
  if (enforced.preview) return [ALLOW_ALL_KEY, '1', PRODUCTION];
  return [ALLOW_ALL_KEY, '1', PUBLIC];
}

/** The line push-env.mjs and entitlement-switch.mjs print about which targets enforce. */
export function enforcementSummary(secrets) {
  const enforced = enforcementFor(secrets);
  const on = TARGETS.filter((target) => enforced[target]);
  const off = TARGETS.filter((target) => !enforced[target]);
  if (off.length === 0)
    return `Entitlements enforced on ${on.join(', ')}: ${ALLOW_ALL_KEY} is removed everywhere. Access follows core.entitlements.`;
  if (on.length === 0)
    return `Entitlements not enforced: ${ALLOW_ALL_KEY}=1 on ${off.join(', ')} (every organization can open every app).`;
  return `Entitlements enforced on ${on.join(', ')} (${ALLOW_ALL_KEY} removed there); not enforced on ${off.join(', ')} (${ALLOW_ALL_KEY}=1).`;
}

/**
 * The Vercel projects that get the allow-all switch, in push-env.mjs's order: portal, CRM, WMS,
 * Projects, Pulse (only with both URL_PULSE and PROJECT_PULSE), Crew and Ledger. Names come from
 * deploy/secrets.env with the same defaults push-env.mjs uses. Throws when a required name is missing.
 */
export function productProjects(secrets) {
  const missing = ['PROJECT_PORTAL', 'PROJECT_CRM', 'PROJECT_WMS', 'PROJECT_PROJECTS'].filter(
    (key) => !secrets[key],
  );
  if (missing.length > 0) throw new Error(`${missing.join(', ')} missing from deploy/secrets.env`);
  return [
    secrets.PROJECT_PORTAL,
    secrets.PROJECT_CRM,
    secrets.PROJECT_WMS,
    secrets.PROJECT_PROJECTS,
    ...(secrets.URL_PULSE && secrets.PROJECT_PULSE ? [secrets.PROJECT_PULSE] : []),
    secrets.PROJECT_CREW || 'crew',
    secrets.PROJECT_LEDGER || 'ledger',
  ];
}

/** The variables that get a stand in on preview this run: those whose PREVIEW_ key is absent. */
export function standInsUsed(secrets) {
  return STAND_IN_KEYS.filter((key) => !secrets[PREVIEW_KEYS[key]]);
}

/** The line push-env.mjs prints about previews, or null when every preview key is set. */
export function previewNotice(secrets) {
  const used = standInsUsed(secrets);
  if (used.length === 0) return null;
  const urls = used.filter((key) => key !== 'BETTER_AUTH_SECRET');
  const parts = [
    ...(urls.length > 0 ? [`${urls.join(', ')} get a URL that cannot connect`] : []),
    ...(used.includes('BETTER_AUTH_SECRET') ? ['BETTER_AUTH_SECRET gets a new random value'] : []),
  ];
  const lead = secrets.PREVIEW_DATABASE_URL
    ? 'Preview stand ins:'
    : 'Previews will have no database until the owner sets up a separate preview database (PREVIEW_DATABASE_URL, PREVIEW_DIRECT_URL, PREVIEW_BETTER_AUTH_SECRET). Stand ins so previews still build:';
  return `${lead} ${parts.join('; ')}. No production secret is pushed to preview or development; the check at the end of the run confirms what Vercel holds.`;
}
