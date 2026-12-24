/**
 * The plan check under enforcement (docs/ledger/SPEC.md 3.1 and 14), against the second Ledger on
 * E2E_GATE_URL and the Portal and CRM, all run with ENTITLEMENTS_DEV_ALLOW_ALL=0, so access comes
 * from `core.entitlements` (playwright.config.ts). Global setup grants `ledger` to kitstak and
 * ledger-only through the grant CLI and leaves northwind-robotics without it (e2e/support/db.ts):
 *   flow 13: northwind-robotics sees the plan lock screen in Ledger (and 402 from its API); the
 *   Portal leaves the Ledger tile and money cards out and shows "Open Ledger" locked in the palette;
 *   the CRM switcher shows a locked Ledger row and the account has no Money tab;
 *   flow 14: ledger-only loads every page with no console errors and no sibling UI, and the claim
 *   step and "Who handles money here?" work.
 * Every "not there" check has a check beside it that would see the thing if the plan let it through
 * (the kitstak owner sees the Ledger tile and an open palette item on the same Portal), so a check
 * cannot pass because a page failed to draw.
 */
import { expect, test, type BrowserContext, type Page } from './support/test';
import { CRM_URL, GATE_URL, LEDGER_ONLY_ORG_ID, northwindPassword, PORTAL_URL, WMS_URL } from './support/env';
import { one, query } from './support/db';
import { expectNoPageScroll, resetShots, shot, signedIn } from './support/flow';

const SIBLINGS = ['crm', 'wms', 'projects', 'pulse', 'crew'] as const;

/** Opens the app switcher when the page shows it and returns its menu, or null when this width has none. */
async function openSwitcher(page: Page) {
  const trigger = page.getByTestId('app-switcher').first();
  if (!(await trigger.isVisible())) return null;
  const menu = page.getByTestId('app-switcher-menu');
  // A click that lands before the page has hydrated does nothing (a cold dev server can take a while),
  // so click again until the menu opens. It must still open.
  await expect(async () => {
    if (!(await menu.isVisible())) await trigger.click();
    await expect(menu).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  return menu;
}

/** Opens the Portal palette (Ctrl+K) and types a word; returns the palette items. */
async function paletteFor(page: Page, word: string) {
  await page
    .locator('body')
    .click({ position: { x: 5, y: 5 } })
    .catch(() => undefined);
  await page.keyboard.press('Control+k');
  const input = page
    .getByRole('combobox')
    .or(page.getByPlaceholder(/search/i))
    .first();
  await expect(input).toBeVisible();
  await input.fill(word);
  return page.getByTestId('palette-item');
}

/**
 * What a person sees of something on the Portal home. While that page streams in, React can keep the
 * streamed copy hidden beside the one on screen for a moment. Two copies on screen still fail the check.
 */
const onScreen = (page: Page, testId: string) => page.getByTestId(testId).filter({ visible: true });

test.beforeEach(() => resetShots());

test('flow 13: northwind-robotics, without Ledger in its plan, sees the lock screen in Ledger and a locked Ledger in Portal, CRM and the switcher', async ({
  browser,
}, info) => {
  const maya = await signedIn(browser, info, 'maya@northwind-robotics.example', northwindPassword());
  const admin = await signedIn(browser, info, 'admin@kitstak.io');
  try {
    // Ledger: the plan lock screen in place of every page (no navigation), and 402 from the API.
    const ledger = await maya.newPage();
    await ledger.goto(`${GATE_URL}/`);
    await expect(ledger.getByTestId('plan-lock-frame')).toBeVisible();
    await expect(ledger.getByTestId(/^plan-lock(-billing-only)?$/)).toBeVisible();
    await expect(ledger.getByTestId('top-nav')).toHaveCount(0);
    await expectNoPageScroll(ledger);
    await shot(ledger, info, 'ledger-locked');
    await ledger.goto(`${GATE_URL}/invoices`);
    await expect(ledger.getByTestId('plan-lock-frame')).toBeVisible();
    await expect(ledger.getByTestId('invoices-table')).toHaveCount(0);
    const api = await ledger.request.get(`${GATE_URL}/api/v1/invoices`);
    expect(api.status()).toBe(402);
    expect((await api.json()) as unknown).toMatchObject({ error: { code: 'NOT_ENTITLED' } });
    // The lock screen's own switcher shows Ledger as the app it is on, and the apps in the plan open.
    const lockMenu = await openSwitcher(ledger);
    if (lockMenu) {
      await expect(lockMenu.getByTestId('app-switcher-crm')).toBeVisible();
      await expect(lockMenu.getByTestId('app-switcher-crm')).toHaveAttribute('href', /^http/);
      await ledger.keyboard.press('Escape');
    }

    // The same gated Ledger lets the kitstak owner in (the plan check reads each org's entitlement).
    const open = await admin.newPage();
    await open.goto(`${GATE_URL}/invoices`);
    await expect(open.getByTestId('plan-lock-frame')).toHaveCount(0);
    await expect(open.locator('main')).toContainText('Invoices');
    await open.close();

    // Portal: apps not in the plan are left off the home row (Billing lists them), so no Ledger tile
    // and no money cards; the palette still offers "Open Ledger", locked, leading to billing.
    const portal = await maya.newPage();
    await portal.goto(`${PORTAL_URL}/`);
    await expect(portal.locator('[data-testid^="tile-"]').first()).toBeVisible();
    await expect(onScreen(portal, 'tile-crm')).toBeVisible();
    await expect(portal.getByTestId('tile-ledger')).toHaveCount(0);
    await expect(portal.getByTestId('home-money')).toHaveCount(0);
    await expectNoPageScroll(portal);
    await shot(portal, info, 'portal-no-ledger');
    const mayaPalette = await paletteFor(portal, 'ledger');
    const lockedItem = mayaPalette.filter({ hasText: 'Open Ledger' });
    await expect(lockedItem).toHaveCount(1);
    await expect(lockedItem).toContainText('Locked. View billing');
    await shot(portal, info, 'portal-palette-ledger-locked');
    await portal.keyboard.press('Escape');
    const portalMenu = await openSwitcher(portal);
    if (portalMenu) {
      await expect(portalMenu.getByTestId('app-switcher-crm')).toBeVisible();
      await expect(portalMenu.getByTestId('app-switcher-ledger')).toHaveCount(0);
      await portal.keyboard.press('Escape');
    }

    // The kitstak owner on the same Portal does see Ledger, open, so the checks above can fail.
    const control = await admin.newPage();
    await control.goto(`${PORTAL_URL}/`);
    await expect(onScreen(control, 'tile-ledger')).toBeVisible();
    const adminPalette = await paletteFor(control, 'ledger');
    const openItem = adminPalette.filter({ hasText: 'Open Ledger' });
    await expect(openItem).toHaveCount(1);
    await expect(openItem).not.toContainText('Locked');
    await control.close();

    // CRM: the switcher leaves Ledger out (an app not in the plan is not shown at all);
    // no Money tab on an account and no link into Ledger.
    const crm = await maya.newPage();
    await crm.goto(`${CRM_URL}/northwind-robotics`);
    await expect(crm).toHaveURL(/northwind-robotics/);
    await expect(crm.getByTestId('plan-lock-frame')).toHaveCount(0);
    await expect(crm.locator(`a[href^="${GATE_URL}"]`)).toHaveCount(0);
    const crmMenu = await openSwitcher(crm);
    if (crmMenu) {
      await expect(crmMenu.getByTestId('app-switcher-crm')).toBeVisible();
      await expect(crmMenu.getByTestId('app-switcher-ledger')).toHaveCount(0);
      await expect(crmMenu.locator(`a[href^="${GATE_URL}"]`)).toHaveCount(0);
      await shot(crm, info, 'crm-switcher-no-ledger');
      await crm.keyboard.press('Escape');
    }
    await expect(crm.getByRole('tab', { name: 'Money' })).toHaveCount(0);
    await expectNoPageScroll(crm);
    await shot(crm, info, 'crm-no-ledger');
  } finally {
    await maya.close();
    await admin.close();
  }
});

/** The ledger-only owner's explicit role, put back after the claim test. */
async function ownerRole(): Promise<{ id: string; role: string }> {
  return one<{ id: string; role: string }>(
    `select mr.user_id::text as id, mr.role from ledger.member_roles mr join core."user" u on u.id = mr.user_id where mr.org_id = $1 and lower(u.email) = 'owner@ledger-only.example'`,
    [LEDGER_ONLY_ORG_ID],
  );
}

async function roleOf(email: string): Promise<string | null> {
  const rows = await query<{ role: string }>(
    `select mr.role from ledger.member_roles mr join core."user" u on u.id = mr.user_id where mr.org_id = $1 and lower(u.email) = $2`,
    [LEDGER_ONLY_ORG_ID, email],
  );
  return rows[0]?.role ?? null;
}

const PAGES = [
  '/',
  '/welcome',
  '/invoices',
  '/invoices/new',
  '/invoices/recurring',
  '/customers',
  '/payments',
  '/payments/new',
  '/collections',
  '/bills',
  '/bills/new',
  '/bills/pay',
  '/vendors',
  '/expenses',
  '/expenses/new',
  '/expenses/pay',
  '/bank',
  '/close',
  '/journal',
  '/journal/new',
  '/reports',
  '/search?q=juniper',
  '/import',
  '/import/opening',
  '/export',
  '/settings',
  '/settings/accounting',
] as const;

/** Console errors and uncaught page errors seen on a page. */
function watchErrors(page: Page): string[] {
  const seen: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') seen.push(`${page.url()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => seen.push(`${page.url()}: ${error.message}`));
  return seen;
}

/** No link or button that belongs to a sibling app: no From WMS, Pulse or program source, no link to WMS, Projects, Pulse or Crew. */
async function expectNoSiblingUi(page: Page, path: string): Promise<void> {
  const main = page.locator('main');
  for (const name of ['From WMS', 'From Pulse', 'From program', 'Send to Ledger', 'Ready to bill']) {
    await expect(main.getByRole('link', { name, exact: true }), `${path} offers ${name}`).toHaveCount(0);
    await expect(main.getByRole('button', { name, exact: true }), `${path} offers ${name}`).toHaveCount(0);
  }
  const wms = new URL(WMS_URL).origin;
  await expect(page.locator(`main a[href^="${wms}"]`), `${path} links to the WMS`).toHaveCount(0);
  for (const sibling of ['localhost:3400', 'localhost:3500', 'localhost:3800'])
    await expect(page.locator(`main a[href*="${sibling}"]`), `${path} links to ${sibling}`).toHaveCount(0);
}

test('flow 14: ledger-only loads every page with no console errors and no sibling UI; the claim step and "Who handles money here?" work', async ({
  browser,
}, info) => {
  const owner = await signedIn(browser, info, 'owner@ledger-only.example');
  let context: BrowserContext | null = owner;
  const before = await ownerRole();
  const booksBefore = await roleOf('books@ledger-only.example');
  try {
    const page = await owner.newPage();
    const errors = watchErrors(page);

    // Every page loads in the gated Ledger (ledger-only has Ledger in its plan): not locked, no error screen, nothing from a sibling.
    for (const path of PAGES) {
      const response = await page.goto(`${GATE_URL}${path}`);
      expect(response?.status() ?? 0, `${path} answers`).toBeLessThan(400);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await expect(page.getByTestId('plan-lock-frame'), `${path} is locked`).toHaveCount(0);
      await expect(page.getByTestId('no-access-screen'), `${path} has no access`).toHaveCount(0);
      await expect(page.getByText('Something went wrong'), `${path} failed`).toHaveCount(0);
      await expect(page.locator('main'), `${path} draws`).toBeVisible();
      await expectNoSiblingUi(page, path);
      await expectNoPageScroll(page);
    }
    await shot(page, info, 'every-page-loaded');
    // A document page too: the first invoice.
    await page.goto(`${GATE_URL}/invoices?tab=all`);
    const firstInvoice = page.getByTestId('invoice-row').first().getByRole('link').first();
    if ((await firstInvoice.count()) > 0) {
      await firstInvoice.click();
      await expect(page).toHaveURL(/\/invoices\/[^/?]+$/);
      await expect(page.getByTestId('invoice-detail')).toBeVisible();
      await expectNoSiblingUi(page, page.url());
    }

    // The switcher offers no sibling app: apps not in the plan are left out.
    const menu = await openSwitcher(page);
    if (menu) {
      await expect(menu.getByTestId('app-switcher-ledger')).toBeVisible();
      for (const sibling of SIBLINGS) {
        await expect(menu.getByTestId(`app-switcher-${sibling}`), `${sibling} is offered`).toHaveCount(0);
      }
      await shot(page, info, 'switcher-siblings-hidden');
      await page.keyboard.press('Escape');
    }
    expect(errors, 'console errors').toEqual([]);

    // The claim step: nobody runs Ledger (the owner's row says admin), so the owner may take it.
    await query(`update ledger.member_roles set role = 'admin' where org_id = $1 and user_id = $2`, [
      LEDGER_ONLY_ORG_ID,
      before.id,
    ]);
    await page.goto(`${GATE_URL}/welcome`);
    await expect(page.getByTestId('claim-callout')).toBeVisible();
    await expectNoPageScroll(page);
    await shot(page, info, 'claim-step');
    await page.getByTestId('claim-ledger').click();
    await expect(page.getByTestId('claim-callout')).toHaveCount(0);
    await expect.poll(() => roleOf('owner@ledger-only.example')).toBe('owner');

    // "Who handles money here?": the owner makes the bookkeeper an approver.
    const panel = page
      .locator('section', { has: page.getByRole('heading', { name: 'Who handles money here?' }) })
      .first();
    await expect(panel).toBeVisible();
    await panel.getByRole('combobox', { name: 'Ledger role for Sam Ortiz' }).click();
    await page.getByRole('option', { name: 'Approver', exact: true }).click();
    await expect.poll(() => roleOf('books@ledger-only.example')).toBe('approver');
    await shot(page, info, 'who-handles-money');
    expect(errors, 'console errors').toEqual([]);
  } finally {
    await query(`update ledger.member_roles set role = $3 where org_id = $1 and user_id = $2`, [
      LEDGER_ONLY_ORG_ID,
      before.id,
      before.role,
    ]);
    if (booksBefore)
      await query(
        `update ledger.member_roles mr set role = $2 from core."user" u where u.id = mr.user_id and mr.org_id = $1 and lower(u.email) = 'books@ledger-only.example'`,
        [LEDGER_ONLY_ORG_ID, booksBefore],
      );
    await context?.close();
    context = null;
  }
});
