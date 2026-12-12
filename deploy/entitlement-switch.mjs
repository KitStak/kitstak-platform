#!/usr/bin/env node
/**
 * Targeted entitlement switch (T-27, docs/architecture/ENTITLEMENT_ACTIVATION.md). Changes ONLY
 * ENTITLEMENTS_DEV_ALLOW_ALL, on the named Vercel target(s) of every product project that
 * deploy/push-env.mjs gives the switch (portal, CRM, WMS, Projects, Pulse when listed, Crew and
 * Ledger). No other variable is changed or removed. To find its records the script lists the project's
 * variables through the API without decrypting them, and keeps only the ENTITLEMENTS_DEV_ALLOW_ALL
 * records (id, targets, Git branch); nothing from that list is printed.
 *
 * A dry run unless --apply is given: it prints the plan and the exact Vercel commands, and makes no
 * Vercel call.
 *
 * Whole targets, from deploy/secrets.env (the same rule push-env.mjs uses, so a later full push agrees):
 *   node deploy/entitlement-switch.mjs --target preview,development [--apply]
 *   node deploy/entitlement-switch.mjs --target production [--apply]   (owner approval required)
 * ENFORCE_ENTITLEMENTS=1 enforces every target; PREVIEW_ENFORCE_ENTITLEMENTS=1 enforces preview and
 * development only. Enforcing a target removes the variable there; otherwise it is set to 1.
 *
 * One preview branch (the rollback rehearsal), whatever deploy/secrets.env says:
 *   node deploy/entitlement-switch.mjs --git-branch <branch> --enforce [--apply]
 *   node deploy/entitlement-switch.mjs --git-branch <branch> --clear [--apply]
 * --enforce adds a Preview value of 0 scoped to that Git branch: Vercel gives a branch value
 * precedence over the all-branches Preview value, and isDevAllowAll reads anything but 1 or true as
 * enforce, so only that branch's previews enforce. --clear deletes that branch record by its id, so
 * the branch follows the all-branches Preview value again. `vercel env rm` is never used (see
 * applyStep), and every step checks afterwards that no other switch record, the all-branches Preview
 * value above all, changed. The run stops at the first failed step.
 *
 * --project <name> (repeatable) limits the run to some of the projects.
 *
 * A changed variable reaches a deployment only when it is built again: redeploy afterwards. Needs the
 * Vercel CLI 64.6.0 or later (`--environment` and `--git-branch`), `vercel login`, and
 * deploy/secrets.env for the project names and VERCEL_TEAM. Prints only those names, never a secret.
 * Plan logic is tested without network: `node --test deploy/entitlement-switch.test.mjs`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ALLOW_ALL_KEY,
  TARGETS,
  allowAllEntry,
  enforcementSummary,
  planTargets,
  productProjects,
} from './env-targets.mjs';

export const USAGE = `Usage:
  node deploy/entitlement-switch.mjs --target <production|preview|development>[,...] [--project <name>]... [--apply]
  node deploy/entitlement-switch.mjs --git-branch <branch> --enforce|--clear [--project <name>]... [--apply]
Without --apply nothing is changed: the plan is printed.`;

/** The branch Vercel builds production from. A Preview value can never be scoped to it. */
const PRODUCTION_BRANCHES = new Set(['main', 'master']);

/** Names passed to the Vercel CLI. Checked, so nothing reaches the shell but plain names. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/**
 * Vercel project names: lowercase letters, digits, `.`, `_` and `-`, up to 100. A name becomes a CLI
 * argument and the folder deploy/.link/<name>, so no slash and no `..` gets through.
 */
const PROJECT_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;

/** True for a name this script passes to the shell and uses as a folder name. */
export function isProjectName(name) {
  return typeof name === 'string' && PROJECT_NAME.test(name) && !name.includes('..');
}

/** The first Vercel CLI with `--environment` and `--git-branch` on `env add`. */
export const MIN_CLI = [64, 6, 0];

/**
 * Reads the command line. Returns `{ targets, gitBranch, branchAction, projects, apply }`, where
 * targets is null for a branch run and gitBranch is null for a whole target run. Throws an Error
 * with the reason and the usage for anything else.
 */
export function parseArgs(argv) {
  const out = { targets: null, gitBranch: null, branchAction: null, projects: [], apply: false };
  const bad = (reason) => new Error(`${reason}\n${USAGE}`);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw bad(`${arg} needs a value.`);
      i += 1;
      return next;
    };
    if (arg === '--apply') out.apply = true;
    else if (arg === '--target') {
      if (out.targets) throw bad('Give --target once, with a comma separated list.');
      out.targets = value()
        .split(',')
        .map((target) => target.trim());
    } else if (arg === '--git-branch') {
      if (out.gitBranch) throw bad('Give --git-branch once.');
      out.gitBranch = value();
    } else if (arg === '--enforce' || arg === '--clear') {
      if (out.branchAction) throw bad('Give one of --enforce or --clear.');
      out.branchAction = arg.slice(2);
    } else if (arg === '--project') out.projects.push(value());
    else throw bad(`Unknown argument '${arg}'.`);
  }

  if (out.targets && out.gitBranch) throw bad('Give --target or --git-branch, not both.');
  if (!out.targets && !out.gitBranch)
    throw bad('Name the target(s) with --target, or a preview branch with --git-branch.');
  if (out.targets) {
    if (out.branchAction) throw bad('--enforce and --clear go with --git-branch only.');
    const unknown = out.targets.filter((target) => !TARGETS.includes(target));
    if (unknown.length > 0 || out.targets.length === 0)
      throw bad(`Unknown target '${unknown.join(',')}'. Targets are ${TARGETS.join(', ')}.`);
    out.targets = TARGETS.filter((target) => out.targets.includes(target));
  } else {
    if (!out.branchAction) throw bad('With --git-branch give --enforce or --clear.');
    if (!SAFE_NAME.test(out.gitBranch) || out.gitBranch.includes('..'))
      throw bad(`'${out.gitBranch}' is not a branch name this script accepts.`);
    if (PRODUCTION_BRANCHES.has(out.gitBranch))
      throw bad(`'${out.gitBranch}' is the production branch. Use --target production instead.`);
  }
  for (const project of out.projects)
    if (!isProjectName(project)) throw bad(`'${project}' is not a project name this script accepts.`);
  return out;
}

/**
 * The plan: `{ projects, steps }`. One step per project and target:
 * `{ project, target, gitBranch, op: 'set' | 'remove', value }`, value null for a remove. Only
 * ALLOW_ALL_KEY is ever planned. Throws when --project names a project the switch does not cover.
 */
export function planSwitch(args, secrets) {
  const all = productProjects(secrets);
  // The PROJECT_* names from deploy/secrets.env reach a shell (`vercel link --project <name>`, run
  // with shell: true) and a path (deploy/.link/<name>). Checked here, before any Vercel call, with
  // isProjectName: stricter than SAFE_NAME, which allows `/` and so could leave deploy/.link.
  const unsafe = all.filter((project) => !isProjectName(project));
  if (unsafe.length > 0)
    throw new Error(
      `deploy/secrets.env names a project this script will not pass to the shell: ${unsafe.map((p) => JSON.stringify(p)).join(', ')}. A project name is lowercase letters, digits, '.', '_' and '-'.`,
    );
  const unknown = args.projects.filter((project) => !all.includes(project));
  if (unknown.length > 0)
    throw new Error(
      `Not a product project of deploy/secrets.env: ${unknown.join(', ')}. Projects: ${all.join(', ')}.`,
    );
  const projects = args.projects.length > 0 ? all.filter((project) => args.projects.includes(project)) : all;

  const steps = [];
  if (args.gitBranch) {
    for (const project of projects)
      steps.push(
        args.branchAction === 'enforce'
          ? { project, target: 'preview', gitBranch: args.gitBranch, op: 'set', value: '0' }
          : { project, target: 'preview', gitBranch: args.gitBranch, op: 'remove', value: null },
      );
    return { projects, steps };
  }
  const byTarget = Object.fromEntries(
    planTargets(allowAllEntry(secrets), secrets).map((t) => [t.target, t.value]),
  );
  for (const project of projects)
    for (const target of args.targets) {
      const value = byTarget[target];
      steps.push(
        value === null
          ? { project, target, gitBranch: null, op: 'remove', value: null }
          : { project, target, gitBranch: null, op: 'set', value },
      );
    }
  return { projects, steps };
}

/**
 * The Vercel CLI arguments that set the value of one step (`env add --force`, run in the project's
 * link folder). The API matches an existing record by key, target and Git branch exactly, so a
 * branch value never replaces the all-branches Preview value. applyStep checks that afterwards.
 */
export function commandFor(step, scope = []) {
  return [
    'env',
    'add',
    ALLOW_ALL_KEY,
    '--environment',
    step.target,
    ...(step.gitBranch ? ['--git-branch', step.gitBranch] : []),
    '--value',
    step.value,
    '--no-sensitive',
    '--force',
    '--yes',
    ...scope,
  ];
}

/**
 * Lists every variable record of a project through the REST API (`GET /v10/projects/{id}/env`, no
 * decrypt, so values stay encrypted and are never printed). Records carry their id, targets and Git
 * branch, which `vercel env ls` output does not.
 */
export function listCommandFor(projectId, scope = []) {
  return ['api', `/v10/projects/${projectId}/env`, '--raw', ...scope];
}

/** Deletes exactly one record by id (`DELETE /v9/projects/{id}/env/{envId}`). */
export function deleteCommandFor(projectId, envId, scope = []) {
  return [
    'api',
    `/v9/projects/${projectId}/env/${envId}`,
    '-X',
    'DELETE',
    '--dangerously-skip-permissions',
    '--silent',
    ...scope,
  ];
}

/** The commands the dry run prints for one step. */
export function plannedCommands(step, scope = []) {
  if (step.op === 'set') return [commandFor(step, scope)];
  return [listCommandFor('<project id>', scope), deleteCommandFor('<project id>', '<record id>', scope)];
}

/** What one step means for the apps, in words. */
export function describeStep(step) {
  const where = step.gitBranch ? `preview, branch ${step.gitBranch}` : step.target;
  if (step.op === 'remove')
    return step.gitBranch
      ? `${step.project} (${where}): remove the branch value; the branch follows the Preview value again`
      : `${step.project} (${where}): remove ${ALLOW_ALL_KEY}; enforces`;
  return `${step.project} (${where}): ${ALLOW_ALL_KEY}=${step.value}; ${step.value === '1' ? 'every app open' : 'enforces'}`;
}

/** True when `vercel --version` printed 64.6.0 or later. */
export function cliSupportsFlags(versionText) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(versionText ?? '');
  if (!match) return false;
  const have = match.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i += 1) if (have[i] !== MIN_CLI[i]) return have[i] > MIN_CLI[i];
  return true;
}

/** Ids Vercel gives env records and projects. Checked before one reaches the shell. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * The ENTITLEMENTS_DEV_ALLOW_ALL records in a `GET /v10/projects/{id}/env` answer, as
 * `{ id, targets, gitBranch, updatedAt }` with gitBranch null for a value that covers every branch.
 * Values are never read. Throws when the answer is not that JSON (`vercel api` exits 0 on a JSON
 * error answer, so the shape is what tells a list from an error).
 */
export function allowAllRecords(stdout) {
  const body = JSON.parse(stdout);
  if (!body || !Array.isArray(body.envs)) throw new Error('no envs list in the answer');
  if (body.pagination && body.pagination.next) throw new Error('the answer is paged');
  return body.envs
    .filter((env) => env && env.key === ALLOW_ALL_KEY)
    .map((env) => {
      if (typeof env.id !== 'string' || !RECORD_ID.test(env.id))
        throw new Error('a record without a usable id');
      const targets = Array.isArray(env.target) ? env.target : env.target ? [env.target] : [];
      return {
        id: env.id,
        targets,
        gitBranch: env.gitBranch ? String(env.gitBranch) : null,
        updatedAt: env.updatedAt ?? null,
      };
    });
}

/** The records a step is about: its target and exactly its branch (null: the all-branches value). */
export function recordsFor(step, records) {
  const branch = step.gitBranch ?? null;
  return records.filter((record) => record.targets.includes(step.target) && record.gitBranch === branch);
}

/**
 * Runs one step through `run(args)`, which runs the Vercel CLI and returns `{ status, stdout,
 * output }`. Returns `{ state: 'done' | 'absent' | 'failed', message }`.
 *
 * `vercel env rm` is never used: in CLI 65 `env rm --git-branch` queries with the branch, gets the
 * all-branches Preview value back as well, and removes the one match without checking its branch,
 * so on a branch with no value of its own it would delete the shared Preview value. Instead the
 * step lists the records through the API, picks only the one whose target and Git branch match
 * exactly, and deletes that record by id. A set uses `env add --force`. Either way the records are
 * listed again afterwards: the step's own record must be there (set) or gone (remove), and every
 * other ENTITLEMENTS_DEV_ALLOW_ALL record, the all-branches Preview value above all, must be exactly
 * as before (same id, targets, branch and updatedAt), or the step fails loudly and the run stops.
 */
export function applyStep(step, run, { projectId, scope = [] }) {
  const what = describeStep(step);
  const failed = (reason) => ({ state: 'failed', message: `${what}: ${reason}` });
  if (!RECORD_ID.test(projectId ?? '')) return failed('no usable project id, not changed.');
  const list = () => {
    const answer = run(listCommandFor(projectId, scope));
    if (answer.status !== 0) throw new Error('listing the variables through the Vercel API failed');
    return allowAllRecords(answer.stdout);
  };

  let before;
  try {
    before = list();
  } catch (error) {
    return failed(`${error.message}, not changed.`);
  }
  const own = recordsFor(step, before);
  if (own.length > 1) return failed(`${own.length} records match this target and branch; fix it by hand.`);
  // A record made in the dashboard can cover several targets. Setting or deleting it here would
  // change the other targets too (production among them), so neither op touches it.
  if (own.length === 1 && own[0].targets.length > 1)
    return failed(
      `the record covers ${own[0].targets.join(', ')}, not ${step.target} alone; not changed. Split it by hand (one record per target) and run again.`,
    );

  let state = 'done';
  if (step.op === 'remove') {
    if (own.length === 0) state = 'absent';
    else if (run(deleteCommandFor(projectId, own[0].id, scope)).status !== 0)
      return failed('deleting the record through the Vercel API failed.');
  } else if (run(commandFor(step, scope)).status !== 0) return failed('vercel env add failed.');

  let after;
  try {
    after = list();
  } catch (error) {
    return failed(`${error.message} after the change; check it by hand.`);
  }
  const ownAfter = recordsFor(step, after);
  // The other records first: a changed or missing all-branches Preview value is the failure the
  // operator must see, even when the step's own record is wrong as well.
  const others = (records, mine) =>
    records
      .filter((record) => !mine.some((m) => m.id === record.id))
      .map((r) => `${r.id}:${r.targets.join(',')}:${r.gitBranch ?? ''}:${r.updatedAt ?? ''}`)
      .sort()
      .join(' ');
  if (others(before, own) !== others(after, ownAfter)) {
    const shared = (records) => records.find((r) => r.gitBranch === null && r.targets.includes('preview'));
    const was = shared(before);
    const now = shared(after);
    if (step.gitBranch && was && (!now || now.id !== was.id || now.updatedAt !== was.updatedAt))
      return failed(
        `the all-branches Preview value is ${now ? 'changed' : 'gone'}. Every preview may now enforce: put it back at once (node deploy/entitlement-switch.mjs --target preview,development --apply, or the dashboard).`,
      );
    return failed(`another ${ALLOW_ALL_KEY} record changed during this step; check every target by hand.`);
  }
  if (step.op === 'remove' && ownAfter.length !== 0)
    return failed('the record is still there after the delete.');
  if (step.op === 'set' && ownAfter.length !== 1) return failed('the value is not there after env add.');
  return { state, message: state === 'absent' ? `${what}: already not set` : `done: ${what}` };
}

function parseEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function vercel(args, cwd) {
  return execFileSync('vercel', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: true,
  });
}

/** Runs the Vercel CLI and returns its exit status, its stdout, and stdout and stderr together. Never throws. */
function runVercel(args, cwd) {
  const result = spawnSync('vercel', args, { cwd, encoding: 'utf8', shell: true });
  const stdout = result.stdout ?? '';
  return { status: result.status ?? 1, stdout, output: `${stdout}\n${result.stderr ?? ''}` };
}

/** The project id `vercel link` wrote into the link folder. */
function linkedProjectId(cwd) {
  try {
    return JSON.parse(readFileSync(path.join(cwd, '.vercel', 'project.json'), 'utf8')).projectId ?? null;
  } catch {
    return null;
  }
}

function vercelOutput(args, cwd) {
  const run = spawnSync('vercel', args, { cwd, encoding: 'utf8', shell: true });
  if (run.status !== 0) throw new Error(`vercel ${args.slice(0, 2).join(' ')} failed`);
  return `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
  }
  const root = process.cwd();
  const secretsPath = path.join(root, 'deploy', 'secrets.env');
  if (!existsSync(secretsPath)) fail('deploy/secrets.env not found. Run from the repo root.');
  const secrets = parseEnvFile(secretsPath);
  const scope = secrets.VERCEL_TEAM ? ['--scope', secrets.VERCEL_TEAM] : [];
  if (scope.length > 0 && !SAFE_NAME.test(secrets.VERCEL_TEAM))
    fail('VERCEL_TEAM in deploy/secrets.env is not a plain name.');

  let plan;
  try {
    plan = planSwitch(args, secrets);
  } catch (error) {
    fail(error.message);
  }

  console.log(
    args.gitBranch
      ? `\nBranch ${args.gitBranch}: ${args.branchAction === 'enforce' ? 'enforce on its previews only' : 'back to the Preview value'}. deploy/secrets.env is not consulted for the value.`
      : `\nFrom deploy/secrets.env: ${enforcementSummary(secrets)}`,
  );
  if (args.targets?.includes('production'))
    console.log(
      "Production is in this run. It needs the owner's written approval (ENTITLEMENT_ACTIVATION.md section 9).",
    );
  console.log(`Only ${ALLOW_ALL_KEY} is touched. Plan:`);
  for (const step of plan.steps) {
    console.log(`  ${describeStep(step)}`);
    for (const command of plannedCommands(step, scope)) console.log(`      vercel ${command.join(' ')}`);
  }

  if (!args.apply) {
    console.log('\nDry run: nothing was changed. Add --apply to run the commands above.');
    return;
  }

  let version = '';
  try {
    version = vercelOutput(['--version'], root);
  } catch {
    fail('The Vercel CLI did not answer `vercel --version`. Install it and run `vercel login`.');
  }
  if (!cliSupportsFlags(version))
    fail(`Vercel CLI ${MIN_CLI.join('.')} or later is needed (npm i -g vercel).`);

  const failed = [];
  for (const project of plan.projects) {
    const cwd = path.join(root, 'deploy', '.link', project);
    mkdirSync(cwd, { recursive: true });
    try {
      vercel(['link', '--yes', '--project', project, ...scope], cwd);
    } catch {
      failed.push(`${project}: vercel link failed, nothing changed there.`);
      continue;
    }
    const run = (cmd) => runVercel(cmd, cwd);
    const projectId = linkedProjectId(cwd);
    for (const step of plan.steps.filter((s) => s.project === project)) {
      const result = applyStep(step, run, { projectId, scope });
      if (result.state === 'failed') {
        // Stop at the first failure: nothing more is changed until a person has looked.
        failed.push(result.message);
        fail(
          `Stopped, nothing after this step was changed:\n  ${failed.join('\n  ')}\nCheck with \`vercel api /v10/projects/<id>/env\` (the id is in deploy/.link/${project}/.vercel/project.json).`,
        );
      }
      console.log(`  ${result.message}`);
    }
  }
  if (failed.length > 0) fail(`Not every step ran:\n  ${failed.join('\n  ')}`);
  console.log(
    args.gitBranch
      ? `\n✓ Done. Redeploy the previews of ${args.gitBranch} (push a commit to it): a variable reaches a deployment only when it is built.`
      : '\n✓ Done. Redeploy each project on the changed target(s): a variable reaches a deployment only when it is built.',
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
