#!/usr/bin/env node
// Picks the CI jobs a pull request needs from the files it changes (fix list F-132).
//
//   node deploy/ci-scope.mjs <base-sha> <head-sha>   jobs for the files changed between the two
//   node deploy/ci-scope.mjs --all                   every job (pushes to main)
//
// Prints the job list as JSON and, inside GitHub Actions, writes it to $GITHUB_OUTPUT as `check`.
// The names of the jobs left out go to `skip`: ci.yml reports each of them as passed under its own
// name, because the ruleset on main requires every app check before a merge (fix list F-134).
// A change inside one app runs that app's job and the packages job, because package tests read
// every app's source (the route manifest, the role wrappers and the canonical writer check). A change
// to a file that another app's tests read runs that app's job too (READ_BY, fix list F-164). A
// change to a package's own tests runs the packages job alone. A
// change to shared package code, a deploy script, ci.yml or a root file runs every job, because it
// can break any app. Docs, Markdown, data fixes (run by hand), tools/ (not a workspace package),
// the other workflows and the tenant guard SQL (run by the nightly configuration matrix) run none.
// The format job always runs.
// The MCP server (tools/kitstak-mcp) has its own npm lockfile and its own job in ci.yml, outside this
// list. `mcp` in $GITHUB_OUTPUT is true when the server, the Projects schemas its tests parse with, a
// migration of an app it reads, or anything that runs every job changes.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const JOBS = [
  { name: 'wms', filter: 'kitstak-wms', db: true, build: true, timeout: 55 },
  { name: 'crm', filter: 'kitstak-crm', db: true, build: true, timeout: 45 },
  { name: 'projects', filter: 'kitstak-projects', db: true, build: true, timeout: 45 },
  { name: 'pulse', filter: 'kitstak-pulse', db: true, build: true, timeout: 45 },
  { name: 'portal', filter: 'kitstak-portal', db: true, build: true, timeout: 45 },
  { name: 'crew', filter: 'kitstak-crew', db: true, build: true, timeout: 45 },
  { name: 'ledger', filter: 'kitstak-ledger', db: true, build: true, timeout: 45 },
  { name: 'web', filter: 'kitstak-web', db: false, build: true, timeout: 30 },
  { name: 'packages', filter: './packages/*', db: true, build: false, timeout: 20 },
  { name: 'events', filter: '@kitstak/events', db: true, build: false, timeout: 15 },
  { name: 'contracts', filter: '@kitstak/contracts', db: false, build: false, timeout: 10 },
  { name: 'capabilities', filter: '@kitstak/capabilities', db: false, build: false, timeout: 10 },
  { name: 'notifications', filter: '@kitstak/notifications', db: true, build: false, timeout: 10 },
  { name: 'documents', filter: '@kitstak/documents', db: true, build: false, timeout: 10 },
  { name: 'workflow', filter: '@kitstak/workflow', db: true, build: false, timeout: 10 },
];

// A test file or test fixture inside a workspace package.
const PACKAGE_TEST = /^packages\/(?:.+\/)?(?:test|tests|__tests__)\/|^packages\/.+\.test\.[cm]?[jt]sx?$/;

const APP_JOBS = new Set(['wms', 'crm', 'projects', 'pulse', 'portal', 'crew', 'ledger', 'web']);

// Files that the tests of another app read: the marketing site checks its product claims against the
// source of Projects and Pulse and against the Pulse spec. ci-scope.test.mjs fails when an app test
// reads another app's source that is not listed here.
const READ_BY = [
  { path: 'apps/projects/src/', job: 'web' },
  { path: 'apps/pulse/src/', job: 'web' },
  { path: 'docs/pulse/SPEC.md', job: 'web' },
];

/** True for a path no test reads, apart from the ones in READ_BY. */
function isIgnored(path) {
  return (
    path.endsWith('.md') ||
    path.startsWith('docs/') ||
    path.startsWith('tools/') ||
    path.startsWith('deploy/data-fixes/') ||
    path.startsWith('deploy/tenant-guards/') ||
    path.startsWith('.github/assets/') ||
    (path.startsWith('.github/workflows/') && path !== '.github/workflows/ci.yml') ||
    path === '.git-blame-ignore-revs'
  );
}

/** The jobs to run for a list of changed paths, in the order of JOBS. */
export function selectJobs(paths) {
  const names = new Set();
  for (const raw of paths) {
    const path = raw.trim().replaceAll('\\', '/');
    for (const read of READ_BY) if (path.startsWith(read.path)) names.add(read.job);
    if (!path || isIgnored(path)) continue;
    const app = /^apps\/([^/]+)\//.exec(path)?.[1];
    if (app && APP_JOBS.has(app)) {
      names.add(app);
      names.add('packages');
      continue;
    }
    if (PACKAGE_TEST.test(path)) {
      names.add('packages');
      continue;
    }
    return JOBS;
  }
  return JOBS.filter((job) => names.has(job.name));
}

/** True when a change needs the MCP server's own job. */
export function needsMcp(paths) {
  const changed = paths
    .map((raw) => raw.trim().replaceAll('\\', '/'))
    .filter((path) => path && !path.endsWith('.md'));
  return (
    changed.some(
      (path) =>
        path.startsWith('tools/kitstak-mcp/') ||
        path.startsWith('apps/projects/src/lib/') ||
        /^apps\/(crm|wms|projects)\/drizzle\//.test(path),
    ) || selectJobs(changed) === JOBS
  );
}

/** The names of the jobs a selection leaves out, in the order of JOBS. */
export function skippedJobs(selected) {
  const chosen = new Set(selected.map((job) => job.name));
  return JOBS.filter((job) => !chosen.has(job.name)).map((job) => job.name);
}

function changedPaths(base, head) {
  const out = execFileSync('git', ['diff', '--name-only', `${base}...${head}`], { encoding: 'utf8' });
  return out.split('\n').filter(Boolean);
}

function main(args) {
  let jobs;
  let mcp;
  if (args[0] === '--all') {
    jobs = JOBS;
    mcp = true;
  } else if (args.length === 2 && args.every(Boolean)) {
    const paths = changedPaths(args[0], args[1]);
    jobs = selectJobs(paths);
    mcp = needsMcp(paths);
  } else {
    console.error('Usage: node deploy/ci-scope.mjs <base-sha> <head-sha> | --all');
    process.exit(2);
  }
  const json = JSON.stringify(jobs);
  const skip = skippedJobs(jobs);
  console.log(jobs.length ? `Jobs: ${jobs.map((job) => job.name).join(', ')}` : 'Jobs: none');
  console.log(skip.length ? `Not needed: ${skip.join(', ')}` : 'Not needed: none');
  console.log(`MCP server: ${mcp ? 'yes' : 'not needed'}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `check=${json}\nskip=${JSON.stringify(skip)}\nmcp=${mcp}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
