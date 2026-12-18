// T-19 §2.4. Cover the release set on every push. Integrated roles first,
// then both overlays and all remaining single, pair and all-but-one sets.
import { strict as assert } from 'node:assert';

export function browserPlans(app) {
  const product = app === 'portal' ? 'crm' : app;
  return [
    'C-63',
    ...(app === 'portal' ? [] : ['standalone-view']),
    'V-' + product,
    'L-' + product,
    'C-00',
    'C-01',
    'C-02',
    'C-04',
    'C-08',
    'C-16',
    'C-32',
    'C-31',
    'C-47',
    'C-55',
    'C-59',
    'C-61',
    'C-62',
    'C-05',
    'C-03',
    'C-34',
    'C-40',
    'C-12',
  ];
}

export function lockedPath(app, slug, path) {
  if (app === 'crm') return '/' + slug + '/locked';
  if (app === 'wms') return '/locked';
  return path;
}

const writes = {
  crm: '/api/v1/boards',
  wms: '/api/clients',
  projects: '/api/v1/tasks',
  pulse: '/api/v1/programs/track',
  crew: '/api/v1/skills/cards',
  ledger: '/api/v1/attachments',
};

// Empty payloads cannot create records. The plan must stop the request
// before validation, with a view-only code distinct from a missing plan.
async function readOnlyWrite(page, app) {
  const result = await page.evaluate(
    async ({ route, upload }) => {
      const session = await (await fetch('/api/auth/get-session')).json();
      const headers = { 'x-org-id': session.session.activeOrganizationId };
      if (!upload) headers['Content-Type'] = 'application/json';
      const answer = await fetch(route, {
        method: 'POST',
        headers,
        body: upload ? new FormData() : '{}',
        redirect: 'error',
      });
      const body = await answer.json();
      return [answer.status, body.error?.code ?? body.code];
    },
    { route: writes[app], upload: app === 'crew' || app === 'ledger' },
  );
  assert.deepEqual(result, [402, app === 'wms' ? 'PLAN_READ_ONLY' : 'plan.read_only']);
}

export async function checkMatrix(page, app, states, ready, role = 'owner') {
  const entries = Object.entries(states);
  assert.equal(entries.length, 6);
  if (app === 'portal') {
    for (const [product, state] of entries) {
      const tile = page.getByTestId('tile-' + product);
      // Only the CI owner receives every app grant. The other two have CRM.
      const linked = role === 'owner' || product === 'crm';
      assert.equal(await tile.isVisible(), linked && (state === 'F' || state === 'V'), product);
      const badge = page.getByTestId('tile-plan-' + product);
      assert.equal(await badge.isVisible(), linked && state === 'V');
      if (linked && state === 'V') assert.match(await badge.innerText(), /View only/i);
    }
    return;
  }
  const locked = states[app] === 'A' || states[app] === 'L';
  assert.equal(await page.getByTestId('plan-lock-frame').isVisible(), locked);
  if (locked) {
    assert.equal(await page.locator(ready).count(), 0);
    return;
  }
  if (role === 'owner' && states[app] === 'V') await readOnlyWrite(page, app);
}

// The launcher can show local app matches before the record search
// completes. A missing source or a result from a disabled app must fail.
export function checkSearch(body, allowed) {
  assert.equal(body.ok, true);
  assert.deepEqual(body.failed ?? [], []);
  assert.ok(Array.isArray(body.results));
  for (const row of body.results) assert.ok(row.app === 'portal' || allowed.includes(row.app));
}

// The shell can be visible before hydration. Wait for the interactive menu
// and compare the complete set, including absence of any extra module.
export async function checkNavigation(page, app, states, expect) {
  const allowed = Object.keys(states)
    .filter((product) => ['F', 'V'].includes(states[product]))
    .sort();
  if (app === 'portal') {
    const input = page.getByTestId('launcher-search');
    const results = page.locator('[data-testid="search-result"][data-kind="app"]');
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/search' && r.request().method() === 'POST',
      ),
      expect(async () => {
        if (!(await results.first().isVisible())) {
          await input.fill('');
          await input.fill('KitStak');
        }
        await expect(results.first()).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 30_000 }),
    ]);
    assert.equal(response.status(), 200);
    checkSearch(await response.json(), allowed);
    assert.deepEqual(await results.evaluateAll((els) => els.map((el) => el.dataset.app).sort()), allowed);
    return;
  }
  const menu = page.getByTestId('app-switcher-menu');
  await expect(async () => {
    if (!(await menu.isVisible())) await page.getByTestId('app-switcher').first().click();
    await expect(menu).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  const apps = menu.getByTestId('app-switcher-apps').locator('a[data-testid]');
  await expect
    .poll(
      () =>
        apps.evaluateAll((els) => els.map((el) => el.dataset.testid.slice('app-switcher-'.length)).sort()),
      { timeout: 15_000 },
    )
    .toEqual(['portal', ...allowed].sort());
}
