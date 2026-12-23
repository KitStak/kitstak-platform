// T-00 and T-07. One disposable CI service and one built app. Run from the repository root.
// Keep session data, fixture output, Playwright exceptions and Next logs out of artifacts.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { LOCAL_ONLY_PROXY } from '../../packages/config/playwright/local-hosts.mjs';
import { demoPassword } from '../dev/demo-password.mjs';
import { routes } from '../dev/shot-routes.mjs';
import { checkFlows } from './screen-flows.mjs';
import { browserPlans, checkMatrix, checkNavigation, lockedPath } from './screen-matrix.mjs';

const { chromium, expect } = createRequire(new URL('../../apps/portal/package.json', import.meta.url))(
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

async function login(page, data, role, previousOrg) {
  // Real Chromium requests honor the Secure cookies used by production builds on loopback.
  const response = await page.goto(origin + '/api/auth/get-session');
  verify(response?.status() === 200 && new URL(page.url()).origin === origin);
  if (previousOrg) {
    const current = await response.json();
    verify(current.user?.email === data[role] && current.session?.activeOrganizationId === previousOrg);
    return previousOrg;
  }
  const orgId = await page.evaluate(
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
        auth.session?.activeOrganizationId === org.id &&
        org.id
      );
    },
    { email: data[role], password: data.password, slug: data.slug },
  );
  verify(typeof orgId === 'string' && orgId.length > 0);
  return orgId;
}

// Separate Chromium profiles model three people returning to the same workspace
// after each plan change. Sessions live only in memory and never enter artifacts.
async function profile(browser, role) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== origin) return route.abort();
    return route.continue();
  });
  context.setDefaultTimeout(60_000);
  return { context, role };
}
async function scenario(person, plan, data) {
  const { context, role } = person;
  const page = await context.newPage();
  try {
    let failed = false;
    page.on('pageerror', () => {
      failed = true;
    });
    page.on('response', (r) => {
      if (r.status() >= 500) failed = true;
      if (r.status() >= 400 && r.url().startsWith(origin + '/api/auth/'))
        console.error('Auth HTTP', r.status());
    });
    const locked = data.states[app] === 'A' || data.states[app] === 'L';
    const label = [app, plan, role].join('-');
    phase = label + ' login';
    person.orgId = await login(page, data, role, person.orgId);
    const capture = async (path, ready, name) => {
      phase = name + ' navigation';
      const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
      verify(response?.status() === 200 && new URL(page.url()).origin === origin);
      phase = name + ' expected content';
      await page.locator(ready).first().waitFor({ state: 'visible' });
      if (name === label) {
        phase = label + ' route, plan and navigation';
        await checkMatrix(page, app, data.states, routes[app][0].ready, role);
      }
      if (app === 'portal' && path === '/') {
        // The menu must reflect the actual grant, even when a custom role
        // belongs to a member who would otherwise have broader access.
        verify(
          (await page.getByTestId('action-invite').isVisible()) === (role === 'owner' && plan !== 'C-00'),
        );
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
      verify(
        !failed &&
          final.origin === origin &&
          final.pathname === (locked ? lockedPath(app, data.slug, expected.pathname) : expected.pathname),
      );
      if (expected.search) verify(final.search === expected.search);
      results.push({
        plan,
        role,
        path,
        finalPath: final.pathname,
        screenshot: name + '.png',
        status: response.status(),
        access: data.states[app] ?? 'core',
        ...(name === label && role === 'owner' && data.states[app] === 'V' ? { writeStatus: 402 } : {}),
        verified: true,
      });
      console.log('Verified', name);
    };
    const { path, ready } = routes[app][0];
    const noTile = app === 'portal' && role !== 'owner' && !['F', 'V'].includes(data.states.crm);
    await capture(
      path.replace(':org', data.slug),
      locked
        ? '[data-testid="plan-lock"]'
        : plan === 'C-00'
          ? '[data-testid="launcher-no-apps"]'
          : noTile
            ? '[data-testid="launcher-no-access"]'
            : ready,
      label,
    );
    if (role === 'owner' && !locked && plan !== 'C-00') {
      phase = label + ' navigation choices';
      await checkNavigation(page, app, data.states, expect);
      await page.screenshot({
        path: out + '/' + label + '-navigation.png',
        animations: 'disabled',
        mask: [page.locator('input[type=password],input[type=email]'), page.getByText(/\S+@\S+\.\S+/)],
      });
      results.at(-1).navigation = label + '-navigation.png';
    }
    if (role === 'owner' && data.states[app] === 'F') {
      await checkFlows({ page, app, configuration: plan, capture, slug: data.slug, origin, expect });
    }
    if (app === 'portal' && role === 'owner' && plan === 'C-63') {
      await capture(
        '/settings/organization/roles?app=core',
        'p:text-is("Screenshot reader")',
        label + '-permissions',
      );
    }
    verify(!failed);
  } finally {
    await page.close();
  }
}

async function checkPlan(people, plan) {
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
    for (const person of people) await scenario(person, plan, data);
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
  const browser = await chromium.launch({
    proxy: LOCAL_ONLY_PROXY,
    executablePath: env.CHROMIUM_EXECUTABLE_PATH,
  });
  try {
    const people = await Promise.all(['owner', 'viewer', 'custom'].map((role) => profile(browser, role)));
    // The DB-backed IP limit of 120 session checks resets after a minute
    // of inactivity, including across server restarts. Pause with all pages
    // and servers closed, leaving room for each app's own session requests.
    let completed = 0;
    for (const plan of browserPlans(app)) {
      if (completed && completed % 8 === 0) await sleep(61_000);
      await checkPlan(people, plan);
      completed++;
    }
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
