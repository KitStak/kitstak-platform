#!/usr/bin/env node
/**
 * Screenshot helper for seeded apps. Signs in for real, then captures each
 * path in light and dark, at desktop and phone widths.
 *
 *   node deploy/dev/shot.mjs /billing
 *   node deploy/dev/shot.mjs --app crm /northwind-robotics
 *   node deploy/dev/shot.mjs --anon /signup /login
 *   node deploy/dev/shot.mjs --theme dark --size phone --full /billing
 *   node deploy/dev/shot.mjs --app portal --manifest --standalone
 *   node deploy/dev/shot.mjs --app crew --manifest
 *   node deploy/dev/shot.mjs --app ledger --manifest --size desktop --theme light
 *   node deploy/dev/shot.mjs --app crm --manifest --org northwind-robotics
 *
 * Options
 *   --app <name>       portal (default), crm, wms, projects, pulse, crew, ledger, web. Picks the port.
 *   --manifest         verify local seeded owner routes in shot-routes.mjs
 *   --standalone       use standalone expectations for a preconfigured local manifest (no apps in Portal)
 *   --org <slug>       workspace for manifest sign-in (WMS and Ledger use kitstak, others northwind-robotics)
 *   --base <url>       use this origin instead of --app
 *   --user / --password  who signs in (default: seeded owner). In manifest mode,
 *                      --user and --password can also be supplied via SHOT_USER and SHOT_PASSWORD.
 *   Set CHROMIUM_EXECUTABLE_PATH to use system Chromium instead of Playwright's browser.
 *   --anon             do not sign in (public pages such as /signup)
 *   --theme <light|dark>   only one theme (default: both)
 *   --size <desktop|phone|tablet|WIDTHxHEIGHT>  repeatable (default: desktop and phone)
 *   --full             capture the whole page, not just the first screen
 *   --out <dir>        where files go (default: deploy/dev/.run/shots)
 *   --prefix <text>    put this in front of every file name
 *   --click <selector> click this before the capture (open a menu, a dialog)
 *   --wait <ms>        extra settle time after load (default 600)
 *   --reduced-motion   emulate prefers-reduced-motion: reduce
 *
 * Files are named <prefix->-<path>-<size>-<theme>.png. The script prints the HTTP status of
 * every page, and exits 1 when a page answers 500 or above. Manifest mode also requires
 * the expected path, successful response and visible page content. Files include the app
 * name. Manifest sessions are kept in memory and console messages stay out of the log.
 *
 * Sign in goes through POST /api/auth/sign-in/email on the same origin, so the cookie is the
 * real Better Auth session. It is saved in deploy/dev/.run/sessions and reused, because sign
 * in is rate limited. The theme is the `kitstak-theme` cookie that every app reads.
 */
import fs from 'node:fs';
import { demoPassword } from './demo-password.mjs';
import { routes } from './shot-routes.mjs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isLocalUrl, LOCAL_ONLY_PROXY } from '../../packages/config/playwright/local-hosts.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

// The paired role checks in packages/config-matrix/scripts/ci-paired.ts also parse these defaults.
const northwind = {
  user: 'maya@northwind-robotics.example',
  password: 'Northwind-Demo-2026!',
};
const PORTS = {
  portal: 3300,
  crm: 3100,
  wms: 3000,
  projects: 3400,
  pulse: 3500,
  web: 3600,
  ledger: 3700,
  crew: 3800,
};
const SIZES = {
  desktop: { width: 1440, height: 900, mobile: false },
  tablet: { width: 820, height: 1180, mobile: true },
  phone: { width: 390, height: 844, mobile: true },
};

// Playwright errors can contain headers, cookies and response bodies.
class CaptureError extends Error {}

function loadPlaywright() {
  for (const name of [
    'playwright',
    '@playwright/test',
    '../../apps/portal/node_modules/@playwright/test',
    '/opt/node-tools/node_modules/playwright',
  ]) {
    try {
      return require(name);
    } catch {
      // try the next place
    }
  }
  throw new CaptureError('Playwright was not found. It is preinstalled globally in the dev container.');
}

function parseSize(value) {
  if (SIZES[value]) return { name: value, ...SIZES[value] };
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) throw new CaptureError('Unknown --size. Use desktop, phone, tablet or WIDTHxHEIGHT.');
  const width = Number(match[1]);
  return { name: value, width, height: Number(match[2]), mobile: width < 700 };
}

function parseArgs(argv) {
  const options = {
    app: 'portal',
    base: null,
    out: path.join(HERE, '.run', 'shots'),
    manifest: false,
    standalone: false,
    org: null,
    user: null,
    password: null,
    anon: false,
    themes: ['light', 'dark'],
    sizes: [],
    full: false,
    wait: 600,
    prefix: '',
    click: null,
    reducedMotion: false,
    paths: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (argv[i] === undefined) throw new CaptureError(`${arg} needs a value.`);
      return argv[i];
    };
    switch (arg) {
      case '--app':
        options.app = next();
        break;
      case '--manifest':
        options.manifest = true;
        break;
      case '--standalone':
        options.standalone = true;
        break;
      case '--org':
        options.org = next();
        break;
      case '--base':
        options.base = next();
        break;
      case '--out':
        options.out = path.resolve(next());
        break;
      case '--user':
        options.user = next();
        break;
      case '--password':
        options.password = next();
        break;
      case '--anon':
        options.anon = true;
        break;
      case '--theme':
        options.themes = [next()];
        break;
      case '--size':
        options.sizes.push(parseSize(next()));
        break;
      case '--full':
        options.full = true;
        break;
      case '--wait':
        options.wait = Number(next());
        break;
      case '--prefix':
        options.prefix = next();
        break;
      case '--click':
        options.click = next();
        break;
      case '--reduced-motion':
        options.reducedMotion = true;
        break;
      case '--help':
      case '-h':
        process.stdout.write(
          fs
            .readFileSync(fileURLToPath(import.meta.url), 'utf8')
            .split('*/')[0]
            .replace(/^#!.*\n\/\*\*\n?/, '')
            .replace(/^ \* ?/gm, ''),
        );
        process.exit(0);
        break;
      default:
        if (arg.startsWith('--')) throw new CaptureError('Unknown option. Try --help.');
        options.paths.push(arg);
    }
  }
  if (options.standalone && !options.manifest) throw new CaptureError('--standalone requires --manifest.');
  if (!options.base) {
    if (!PORTS[options.app])
      throw new CaptureError(`Unknown --app. Use one of: ${Object.keys(PORTS).join(', ')}.`);
    options.base = `http://localhost:${PORTS[options.app]}`;
  }
  if (!isLocalUrl(options.base))
    throw new CaptureError('--base must be a local app origin, such as http://localhost:3300 (F-147).');
  options.base = options.base.replace(/\/+$/, '');
  if (options.manifest) {
    const warehouse = options.app === 'ledger' || options.app === 'wms';
    options.org ??= warehouse ? 'kitstak' : 'northwind-robotics';
    if (!Object.hasOwn(routes, options.app))
      throw new CaptureError('No authenticated route manifest for this app.');
    if (options.paths.length || options.anon || options.click)
      throw new CaptureError('--manifest requires sign-in and cannot be combined with paths or --click.');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(options.org)) throw new CaptureError('Invalid organization slug.');
    options.paths = routes[options.app].map((route) => route.path.replace(':org', options.org));
    options.prefix = options.prefix ? options.prefix + '-' + options.app : options.app;
    if (options.standalone) options.prefix += '-standalone';
    const origin = new URL(options.base);
    if (options.base !== origin.origin || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
      throw new CaptureError('--manifest expects a local app origin.');
    options.user ??= process.env.SHOT_USER ?? (warehouse ? 'admin@kitstak.io' : northwind.user);
    options.password ??= process.env.SHOT_PASSWORD ?? demoPassword(options.app);
  }
  options.user ??= northwind.user;
  options.password ??= northwind.password;
  if (options.sizes.length === 0) options.sizes = [parseSize('desktop'), parseSize('phone')];
  if (options.paths.length === 0) options.paths = ['/'];
  if (options.app === 'web') options.anon = true;
  return options;
}

function fileName(options, route, size, theme) {
  const slug =
    route
      .replace(/[?#].*$/, '')
      .replace(/^\/+/, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'home';
  return `${options.prefix ? `${options.prefix}-` : ''}${slug}-${size.name}-${theme}.png`;
}

/**
 * Sign in once per user and origin, then reuse the saved cookies on later contexts and runs.
 * Sign in is limited to 10 tries a minute per address (packages/auth), so signing in for
 * every capture would trip the limit after a few runs.
 */
async function signIn(context, options) {
  const dir = path.join(HERE, '.run', 'sessions');
  const key = `${new URL(options.base).host}-${options.user}`.replace(/[^A-Za-z0-9.@-]+/g, '_');
  const file = path.join(dir, `${key}.json`);
  if (options.session) {
    await context.addCookies(options.session);
    return;
  }
  if (!options.manifest && fs.existsSync(file)) {
    try {
      await context.addCookies(JSON.parse(fs.readFileSync(file, 'utf8')));
      const check = await context.request.get(`${options.base}/api/auth/get-session`);
      const body = check.ok() ? await check.json().catch(() => null) : null;
      if (body?.user?.email === options.user) return;
    } catch {
      // fall through to a fresh sign in
    }
    await context.clearCookies();
  }
  const response = await context.request.post(`${options.base}/api/auth/sign-in/email`, {
    data: { email: options.user, password: options.password, rememberMe: !options.manifest },
    maxRedirects: 0,
    headers: { origin: options.base, 'content-type': 'application/json' },
  });
  if (!response.ok()) {
    const hint =
      response.status() === 429
        ? ' Too many sign in tries. Wait a minute or run deploy/dev/rate-limit-reset.sh.'
        : '';
    throw new CaptureError(`Sign in failed (${response.status()}).${hint}`);
  }
  if (options.manifest) {
    const active = await context.request.post(options.base + '/api/auth/organization/set-active', {
      data: { organizationSlug: options.org },
      maxRedirects: 0,
      headers: { origin: options.base },
    });
    if (!active.ok()) throw new CaptureError('Could not select the screenshot workspace.');
    const org = await active.json();
    const session = await context.request.get(options.base + '/api/auth/get-session', { maxRedirects: 0 });
    const auth = session.ok() ? await session.json() : null;
    if (
      !org?.id ||
      org.slug !== options.org ||
      auth?.user?.email !== options.user ||
      auth?.session?.activeOrganizationId !== org.id
    )
      throw new CaptureError('Unexpected screenshot user or workspace.');
    options.session = await context.cookies();
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(await context.cookies()), { mode: 0o600 });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { chromium } = loadPlaywright();
  fs.mkdirSync(options.out, { recursive: true });
  const browser = await chromium.launch({
    proxy: LOCAL_ONLY_PROXY,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
  });
  let failed = false;
  try {
    for (const size of options.sizes) {
      for (const theme of options.themes) {
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: 1,
          isMobile: size.mobile,
          hasTouch: size.mobile,
          colorScheme: theme === 'dark' ? 'dark' : 'light',
          reducedMotion: options.reducedMotion ? 'reduce' : 'no-preference',
        });
        if (options.manifest) {
          await context.route('**/*', (route) =>
            route
              .request()
              .url()
              .startsWith(options.base + '/')
              ? route.continue()
              : route.abort(),
          );
        }
        if (!options.anon) await signIn(context, options);
        await context.addCookies([
          { name: 'kitstak-theme', value: theme, domain: new URL(options.base).hostname, path: '/' },
        ]);
        const page = await context.newPage();
        const problems = [];
        page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
        page.on('console', (message) => {
          if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
        });
        for (const [index, route] of options.paths.entries()) {
          const url = `${options.base}${route.startsWith('/') ? route : `/${route}`}`;
          const response = await page.goto(url, {
            waitUntil: options.manifest ? 'domcontentloaded' : 'networkidle',
            timeout: 120_000,
          });
          const expected = options.manifest ? routes[options.app][index] : null;
          const ready =
            options.standalone && options.app === 'portal'
              ? '[data-testid="launcher-no-apps"]'
              : expected?.ready;
          if (expected) {
            if (!response?.ok() || page.url() !== url)
              throw new CaptureError(`Unexpected response or redirect at ${route} (${response?.status()}).`);
            await page.locator(ready).first().waitFor({ state: 'visible' });
          }
          // Hide the Next.js dev badge so it never covers the page in a capture.
          await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
          await page.waitForTimeout(options.wait);
          if (options.click) {
            await page.click(options.click, { timeout: 10_000 });
            await page.waitForTimeout(400);
          }
          const file = path.join(options.out, fileName(options, route, size, theme));
          if (expected && (page.url() !== url || !(await page.locator(ready).first().isVisible())))
            throw new CaptureError(`Lost authenticated content at ${route}.`);
          const image = await page.screenshot({
            fullPage: options.full,
            mask: expected
              ? [page.locator('input[type="password"], input[type="email"]'), page.getByText(/\S+@\S+\.\S+/)]
              : [],
          });
          if (expected && page.url() !== url)
            throw new CaptureError('Page changed while taking the screenshot.');
          fs.writeFileSync(file, image);
          const status = response?.status() ?? 0;
          if (status >= 500 || status === 0) failed = true;
          const landed = new URL(page.url()).pathname;
          const moved = landed === new URL(url).pathname ? '' : `  (ended on ${landed})`;
          process.stdout.write(`${status || '???'} ${route} ${size.name} ${theme}${moved}\n    ${file}\n`);
        }
        if (!options.manifest && problems.length)
          process.stdout.write(
            `  browser problems (${size.name}, ${theme}):\n    ${[...new Set(problems)].join('\n    ')}\n`,
          );
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  if (failed) process.exit(1);
}

main().catch((error) => {
  const reason =
    error instanceof CaptureError
      ? error.message
      : 'Capture failed. Check the local app, credentials and browser installation.';
  process.stderr.write(reason + '\n');
  process.exit(1);
});
