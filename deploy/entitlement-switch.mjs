#!/usr/bin/env node
/**
 * Targeted entitlement switch (T-27, docs/architecture/ENTITLEMENT_ACTIVATION.md). Changes ONLY
 * ENTITLEMENTS_DEV_ALLOW_ALL, on the named Vercel target(s) of every product project that
 * deploy/push-env.mjs gives the switch (portal, CRM, WMS, Projects, Pulse when listed, Crew and
 * Ledger). No other variable is read from Vercel, changed or removed.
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
 * enforce, so only that branch's previews enforce. --clear removes the branch value, so the branch
 * follows the all-branches Preview value again.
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
  parseEnvLs,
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

/** The first Vercel CLI with `--environment` and `--git-branch` on `env add`, `env rm` and `env ls`. */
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
    if (!SAFE_NAME.test(project)) throw bad(`'${project}' is not a project name this script accepts.`);
  return out;
}

/**
 * The plan: `{ projects, steps }`. One step per project and target:
 * `{ project, target, gitBranch, op: 'set' | 'remove', value }`, value null for a remove. Only
 * ALLOW_ALL_KEY is ever planned. Throws when --project names a project the switch does not cover.
 */
export function planSwitch(args, secrets) {
  const all = productProjects(secrets);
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

/** The Vercel CLI arguments for one step (`env add` or `env rm`), run in the project's link folder. */
export function commandFor(step, scope = []) {
  const where = ['--environment', step.target, ...(step.gitBranch ? ['--git-branch', step.gitBranch] : [])];
  if (step.op === 'set')
    return [
      'env',
      'add',
      ALLOW_ALL_KEY,
      ...where,
      '--value',
      step.value,
      '--no-sensitive',
      '--force',
      '--yes',
      ...scope,
    ];
  return ['env', 'rm', ALLOW_ALL_KEY, ...where, '--yes', ...scope];
}

/** The Vercel CLI arguments that list one target (and branch) of the linked project. Names only are read. */
export function listCommandFor(step, scope = []) {
  return [
    'env',
    'ls',
    '--environment',
    step.target,
    ...(step.gitBranch ? ['--git-branch', step.gitBranch] : []),
    ...scope,
  ];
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

/**
 * Vercel's answer to `env rm` for a variable that is not there. The CLI (65.x) prints
 * `Environment Variable was not found.` or `Environment Variable <NAME> was not found.` (agent reason
 * `env_not_found`). Only that message counts: a missing project, team or scope (a wrong name or
 * VERCEL_TEAM) stays a failure, so a rollback never reports success while the value is still set.
 */
const VARIABLE_NOT_FOUND =
  /\benv_not_found\b|\bEnvironment Variable (?:"?[A-Z][A-Z0-9_]*"? )?was not found\b/i;
const OTHER_NOT_FOUND = /\b(project|team|scope|user|deployment)\b[^\n]*?\b(not found|does not exist)/i;

/** True when `env rm` failed only because the variable is not set there. */
export function variableNotFound(output) {
  const text = output ?? '';
  return VARIABLE_NOT_FOUND.test(text) && !OTHER_NOT_FOUND.test(text);
}

/**
 * Runs one step through `run(args)`, which runs the Vercel CLI and returns `{ status, output }`
 * (stdout and stderr together). Returns `{ state: 'done' | 'absent' | 'failed', message }`.
 *
 * A branch remove does not list first: `env ls --git-branch` can also show the all-branches
 * Preview value, so a listing cannot tell whether a branch value exists. It runs `env rm
 * --git-branch` and reads Vercel's "not found" as already cleared. A whole target remove lists the
 * target first, as push-env.mjs does, and also reads "not found" as already removed. A set always
 * runs (`--force` replaces a value that is there).
 */
export function applyStep(step, run, scope = []) {
  const what = describeStep(step);
  if (step.op === 'remove' && !step.gitBranch) {
    const listed = run(listCommandFor(step, scope));
    if (listed.status !== 0)
      return { state: 'failed', message: `${what}: vercel env ls failed, not changed.` };
    if (!parseEnvLs(listed.output).includes(ALLOW_ALL_KEY))
      return { state: 'absent', message: `${what}: already not set` };
  }
  const done = run(commandFor(step, scope));
  if (done.status === 0) return { state: 'done', message: `done: ${what}` };
  if (step.op === 'remove' && variableNotFound(done.output))
    return { state: 'absent', message: `${what}: already not set` };
  return { state: 'failed', message: `${what}: vercel ${step.op === 'set' ? 'env add' : 'env rm'} failed.` };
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

/** Runs the Vercel CLI and returns its exit status and stdout and stderr together. Never throws. */
function runVercel(args, cwd) {
  const result = spawnSync('vercel', args, { cwd, encoding: 'utf8', shell: true });
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` };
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
    console.log(`      vercel ${commandFor(step, scope).join(' ')}`);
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
    for (const step of plan.steps.filter((s) => s.project === project)) {
      const result = applyStep(step, run, scope);
      if (result.state === 'failed')
        failed.push(
          `${result.message} Check with \`vercel ${listCommandFor(step, scope).join(' ')}\` in deploy/.link/${project}.`,
        );
      else console.log(`  ${result.message}`);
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
