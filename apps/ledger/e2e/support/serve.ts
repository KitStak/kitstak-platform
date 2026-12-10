/**
 * One e2e server as a production build: `next build` when the source changed since the last build
 * into this dist dir, then `next start`. playwright.config.ts runs it for each app unless
 * E2E_SERVERS=dev.
 *
 *   tsx e2e/support/serve.ts <app> <port> <dist>     e.g. ledger 3700 .next-prod
 *
 * The build is skipped when its key matches: the content of every tracked and untracked file outside
 * the other apps (minus next-env.d.ts, which a build rewrites, and the e2e folder, which no build
 * reads) and every NEXT_PUBLIC_ value (they are inlined at build time). E2E_REBUILD=1 always builds. The dist dir
 * lives inside `.next/` (see each app's next.config.ts), so a dev server of the same app keeps running.
 *
 * Playwright starts the servers one after another, so the first one (E2E_BUILD_ALL, a JSON list of
 * every server) builds every stale app first, 3 at a time; the others then find their build current.
 * A build's output goes to `.next/<name>.build.log`; its end is printed when it fails.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { contentKey, REPO_ROOT } from './content-key';

const ROOT = REPO_ROOT;
const BUILDS_AT_ONCE = 3;

interface Target {
  readonly app: string;
  readonly port: string;
  readonly dist: string;
  /** What playwright.config.ts set for this server on purpose. */
  readonly env: Readonly<Record<string, string>>;
}

function checked(target: Target): Target {
  if (!/^[a-z]+$/.test(target.app) || !/^\d+$/.test(target.port) || !/^\.next-[a-z0-9]+$/.test(target.dist)) {
    process.stderr.write('usage: serve.ts <app> <port> <.next-name>\n');
    process.exit(2);
  }
  return target;
}

const [argApp = '', argPort = '', argDist = ''] = process.argv.slice(2);
const ownKeys = (process.env.E2E_SERVE_SET ?? '').split(',').filter(Boolean);
const self = checked({
  app: argApp,
  port: argPort,
  dist: argDist,
  env: Object.fromEntries(ownKeys.map((name) => [name, process.env[name] ?? ''])),
});
/** Playwright's environment without what the config set for this server. */
const base: NodeJS.ProcessEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !ownKeys.includes(name) && !name.startsWith('E2E_SERVE') && name !== 'E2E_BUILD_ALL',
  ),
) as NodeJS.ProcessEnv;

const appDir = (target: Target): string => path.join(ROOT, 'apps', target.app);
const distDir = (target: Target): string =>
  path.join(appDir(target), '.next', target.dist.slice('.next-'.length));
const nextBin = (target: Target): string =>
  createRequire(path.join(appDir(target), 'package.json')).resolve('next/dist/bin/next');
const label = (target: Target): string => `[e2e ${target.app}:${target.port}]`;

/**
 * Playwright loaded apps/ledger/.env.local into its own environment (support/env.ts), and children
 * inherit it, which would beat a sibling app's own .env.local (dotenv never overrides a set value):
 * WMS would think it lives on the Ledger's URL. So for another app those keys are dropped, except the
 * ones playwright.config.ts set on purpose.
 */
function envFor(target: Target): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...base, ...target.env, NEXT_DIST_DIR: target.dist };
  if (target.app === 'ledger') return next;
  const ledgerEnv = path.join(ROOT, 'apps', 'ledger', '.env.local');
  const keys = existsSync(ledgerEnv)
    ? [...readFileSync(ledgerEnv, 'utf8').matchAll(/^﻿?\s*([A-Z0-9_]+)\s*=/gm)].map((match) => match[1]!)
    : [];
  for (const name of keys) if (!(name in target.env)) delete next[name];
  return next;
}

/**
 * The source part of an app build key: every file except the other apps (no app imports another;
 * shared code lives in packages/), so a Ledger change does not rebuild WMS, Portal or CRM. The
 * Playwright configs and e2e folders are left out too: no build reads them. The Crew suite serves
 * its app through this file too (apps/crew/playwright.config.ts).
 */
const sourceHashes = new Map<string, string>();
function sourceHash(app: string): string {
  const known = sourceHashes.get(app);
  if (known) return known;
  const others = readdirSync(path.join(ROOT, 'apps'))
    .filter((name) => name !== app)
    .map((name) => `:(exclude)apps/${name}`);
  const digest = contentKey([
    '.',
    ':(exclude,glob)**/next-env.d.ts',
    `:(exclude)apps/${app}/e2e`,
    `:(exclude)apps/${app}/playwright.config.ts`,
    ...others,
  ]);
  sourceHashes.set(app, digest);
  return digest;
}

function buildKey(target: Target): string {
  const hash = createHash('sha256').update(sourceHash(target.app));
  for (const [name, value] of Object.entries(envFor(target))
    .filter(([name]) => name.startsWith('NEXT_PUBLIC_'))
    .sort())
    hash.update(`${name}=${value}\n`);
  return hash.digest('hex');
}

function isCurrent(target: Target): boolean {
  const keyFile = path.join(distDir(target), 'e2e-build-key');
  // E2E_REBUILD forces the builds once, in the server that builds them all.
  if (process.env.E2E_REBUILD === '1' && process.env.E2E_BUILD_ALL) return false;
  return (
    existsSync(keyFile) &&
    existsSync(path.join(distDir(target), 'BUILD_ID')) &&
    readFileSync(keyFile, 'utf8').trim() === buildKey(target)
  );
}

function build(target: Target): Promise<void> {
  const log = `${distDir(target)}.build.log`;
  mkdirSync(path.dirname(log), { recursive: true });
  process.stderr.write(
    `${label(target)} next build into ${path.relative(appDir(target), distDir(target))}\n`,
  );
  const started = Date.now();
  const out = openSync(log, 'w');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin(target), 'build'], {
      cwd: appDir(target),
      env: envFor(target),
      stdio: ['ignore', out, out],
    });
    child.on('exit', (code) => {
      closeSync(out);
      if (code !== 0) {
        const tail = readFileSync(log, 'utf8').split(/\r?\n/).slice(-40).join('\n');
        reject(new Error(`${label(target)} next build failed (exit ${code}), see ${log}:\n${tail}`));
        return;
      }
      writeFileSync(path.join(distDir(target), 'e2e-build-key'), buildKey(target));
      process.stderr.write(`${label(target)} built in ${Math.round((Date.now() - started) / 1000)} s\n`);
      resolve();
    });
  });
}

async function buildStale(targets: readonly Target[]): Promise<void> {
  const queue = targets.filter((target) => !isCurrent(target));
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) await build(next);
  };
  await Promise.all(Array.from({ length: Math.min(BUILDS_AT_ONCE, queue.length) }, worker));
}

async function main(): Promise<void> {
  const all = process.env.E2E_BUILD_ALL
    ? (JSON.parse(process.env.E2E_BUILD_ALL) as Target[]).map(checked)
    : [];
  await buildStale(all.length > 0 ? all : [self]);
  const server = spawn(process.execPath, [nextBin(self), 'start', '-p', self.port], {
    cwd: appDir(self),
    env: envFor(self),
    stdio: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => server.kill(signal));
  server.on('exit', (code) => process.exit(code ?? 1));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
