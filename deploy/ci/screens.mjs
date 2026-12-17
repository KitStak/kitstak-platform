// T-00. One disposable CI service and one built app. Run from the repository root.
// Keep session data, fixture output, Playwright exceptions and Next logs out of artifacts.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { demoPassword } from '../dev/demo-password.mjs';
import { routes } from '../dev/shot-routes.mjs';

const { chromium } = createRequire(new URL('../../apps/portal/package.json', import.meta.url))(
  '@playwright/test',
);
const app = process.argv[2];
const origin = 'http://127.0.0.1:3871';
const out = 'test-results/screens';
const results = [];
let phase = 'checking CI environment';
function verify(condition) {
  if (!condition) throw Error('Browser check failed');
}

function fixture(plan) {
  phase = 'setting ' + plan + ' fixture';
  const data = JSON.parse(
    execFileSync(
      'pnpm',
      ['--silent', '--filter', '@kitstak/config-matrix', 'exec', 'tsx', 'scripts/dev-plan.ts', app, plan],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' },
    ),
  );
  const kitstak = app === 'wms' || app === 'ledger';
  verify(data.slug === (kitstak ? 'kitstak' : 'northwind-robotics'));
  const users = [data.owner, data.viewer, data.custom];
  verify(
    new Set(users).size === 3 &&
      users.every(
        (email) =>
          typeof email === 'string' &&
          email.endsWith(kitstak ? '@kitstak.io' : '@northwind-robotics.example'),
      ),
  );
  return { ...data, password: demoPassword(app) };
}

async function login(page, data, role) {
  // Real Chromium requests honor the Secure cookies used by production builds on loopback.
  verify(
    (await page.goto(origin + '/api/auth/get-session'))?.status() === 200 &&
      new URL(page.url()).origin === origin,
  );
  verify(
    await page.evaluate(
      async ({ email, password, slug }) => {
        const post = (path, body) =>
          fetch('/api/auth/' + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            redirect: 'error',
          });
        if (!(await post('sign-in/email', { email, password })).ok) return false;
        const active = await post('organization/set-active', { organizationSlug: slug });
        if (!active.ok) return false;
        const org = await active.json();
        const auth = await (await fetch('/api/auth/get-session', { cache: 'no-store' })).json();
        return (
          org.id &&
          org.slug === slug &&
          auth.user?.email === email &&
          auth.session?.activeOrganizationId === org.id
        );
      },
      { email: data[role], password: data.password, slug: data.slug },
    ),
  );
}

async function scenario(browser, plan, data, role) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  try {
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin !== origin) return route.abort();
      return route.continue();
    });
    context.setDefaultTimeout(60_000);
    const page = await context.newPage();
    let failed = false;
    page.on('pageerror', () => {
      failed = true;
    });
    page.on('response', (r) => {
      if (r.status() >= 500) failed = true;
      if (r.status() >= 400 && r.url().startsWith(origin + '/api/auth/'))
        console.error('Auth HTTP', r.status());
    });
    const label = [app, plan, role].join('-');
    phase = label + ' login';
    await login(page, data, role);
    const capture = async (path, ready, name) => {
      phase = name + ' navigation';
      const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
      verify(response?.status() === 200 && new URL(page.url()).origin === origin);
      phase = name + ' expected content';
      await page.locator(ready).first().waitFor({ state: 'visible' });
      if (app === 'portal' && plan === 'integrated' && path === '/') {
        // The menu must reflect the actual grant, even when a custom role
        // belongs to a member who would otherwise have broader access.
        verify(await page.getByTestId('tile-crm').isVisible());
        verify((await page.getByTestId('action-invite').isVisible()) === (role === 'owner'));
      }
      if (name.endsWith('-permissions')) {
        await page.getByText('Create a custom role', { exact: true }).click();
        await page.locator('input[name=permission]').first().waitFor({ state: 'visible' });
      }
      phase = name + ' screenshot';
      await page.screenshot({
        path: out + '/' + name + '.png',
        animations: 'disabled',
        fullPage: name.endsWith('-permissions'),
        mask: [page.locator('input[type=password],input[type=email]'), page.getByText(/\S+@\S+\.\S+/)],
      });
      const final = new URL(page.url());
      const expected = new URL(path, origin);
      verify(!failed && final.origin === origin && final.pathname === expected.pathname);
      if (expected.search) verify(final.search === expected.search);
      results.push({ plan, role, path, screenshot: name + '.png', status: response.status() });
      console.log('Verified', name);
    };
    const { path, ready } = routes[app][0];
    await capture(
      path.replace(':org', data.slug),
      app === 'portal' && plan === 'standalone' ? '[data-testid="launcher-no-apps"]' : ready,
      label,
    );
    if (app === 'portal' && role === 'owner' && plan === 'integrated') {
      await capture(
        '/settings/organization/roles?app=core',
        'p:text-is("Screenshot reader")',
        label + '-permissions',
      );
    }
  } finally {
    await context.close();
  }
}

async function checkPlan(browser, plan) {
  const data = fixture(plan);
  // Start a fresh process for each plan so no cached entitlement survives the switch.
  phase = 'starting server for ' + plan;
  const server = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3871'],
    { cwd: 'apps/' + app, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  // Wait for our own server to bind. A process already occupying the port must
  // never receive even the synthetic credentials.
  const stopped = once(server, 'exit');
  let ready = false;
  server.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('Ready in')) ready = true;
  });
  try {
    for (let attempt = 0; !ready; attempt++) {
      verify(attempt < 120 && server.exitCode === null);
      await sleep(500);
    }
    for (const role of plan === 'integrated' ? ['owner', 'viewer', 'custom'] : ['owner']) {
      await scenario(browser, plan, data, role);
    }
  } finally {
    server.kill();
    const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
    await stopped;
    clearTimeout(timer);
  }
}

async function main() {
  const env = process.env;
  verify(
    Object.hasOwn(routes, app) &&
      env.KITSTAK_CORE_ROLE_APPS === 'core,crm,wms,projects,pulse,crew,ledger' &&
      env.CI === 'true' &&
      env.BETTER_AUTH_URL === origin &&
      env.ENTITLEMENTS_DEV_ALLOW_ALL === '0' &&
      env.DIRECT_URL === env.DATABASE_URL &&
      /^postgres:\/\/postgres:postgres@127\.0\.0\.1:(5432|5911)\/kitstak_screens$/.test(env.DATABASE_URL),
  );
  mkdirSync('test-results', { recursive: true });
  mkdirSync(out);
  phase = 'launching Chromium';
  const browser = await chromium.launch({ executablePath: env.CHROMIUM_EXECUTABLE_PATH });
  try {
    await checkPlan(browser, 'integrated');
    await checkPlan(browser, 'standalone');
    writeFileSync(
      out + '/results.json',
      JSON.stringify({ app, revision: env.GITHUB_SHA, results }, null, 2) + '\n',
    );
  } finally {
    await browser.close();
  }
}
main().catch(() => {
  console.error('Failed during', phase);
  process.exitCode = 1;
});
