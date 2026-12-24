/**
 * BUILD_PLAN F8 — foundation acceptance gate (items 2 and 3).
 *
 *   2. Every registered route (F4.7) resolves; legacy `?tab=` URLs redirect.
 *   3. Access control: viewer has no Settings menu, viewer gets the 403 page on
 *      /settings/users and 403 on POST /api/tags, a cross-site POST is rejected
 *      (same-origin check; the CSRF token is retired — blueprint §1.4), and
 *      deactivating a user kills their session on the next request.
 *
 * Runs against the shared app (E2E_BASE_URL, default http://localhost:3000) on a
 * freshly reset database: `npm run db:reset && npx playwright test --project=e2e tests/e2e/foundation`.
 */
import { randomBytes } from 'node:crypto';
import { type APIRequestContext, type Page } from '@playwright/test';
import { ROUTE_PATTERNS, ROUTE_REGISTRY } from '../../../src/config/route-registry';
import { LEGACY_TAB_REDIRECTS } from '../../../next.config';
import { expect, test } from '../fixtures/auth';
import { loginViaApi } from '../fixtures/login';
import { e2eBaseUrl } from '../fixtures/roles';

const SENTINEL_ID = '00000000-0000-4000-8000-000000000000';
const DYNAMIC_SEGMENT = /\[[^\]/]+\]/g;
const ERROR_BOUNDARY_TEXT = 'Something went wrong';
const PLACEHOLDER_TEXT = 'Module in progress';
const FORBIDDEN_TEXT = /You don't have access to/;
const ROUTE_TIMEOUT_MS = 120_000;

const baseUrl = e2eBaseUrl();
const sameOrigin = { Origin: baseUrl, Referer: `${baseUrl}/dashboard` } as const;

async function errorCode(res: Awaited<ReturnType<APIRequestContext['post']>>): Promise<string | undefined> {
  const body = (await res.json()) as { code?: string };
  return body.code;
}

/**
 * Adds a person to this company and returns their id. Deactivating someone removes their password
 * for good and ends all their sessions, so it must never happen to a login other specs share.
 */
async function addUser(
  admin: APIRequestContext,
  { email, password }: { readonly email: string; readonly password: string },
): Promise<string> {
  const idOf = async (path: string): Promise<string> => {
    const res = await admin.get(`${baseUrl}${path}`);
    expect(res.ok(), `${path} answered ${res.status()}`).toBe(true);
    const [first] = ((await res.json()) as { data: { id: string }[] }).data;
    if (!first) throw new Error(`${path} is empty`);
    return first.id;
  };
  const res = await admin.post(`${baseUrl}/api/users`, {
    headers: sameOrigin,
    data: {
      firstName: 'KS-TEST',
      lastName: 'Deactivated',
      email,
      userType: 'Operation',
      password,
      confirmPassword: password,
      sendWelcomeEmail: false,
      isActive: true,
      roleIds: [await idOf('/api/roles?ps=1')],
      warehouseIds: [await idOf('/api/warehouses?ps=1')],
      allClients: true,
      clientIds: [],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

test.describe('F8.2 every registered route resolves', () => {
  for (const pattern of ROUTE_PATTERNS) {
    const isDynamic = pattern.includes('[');
    const url = pattern.replace(DYNAMIC_SEGMENT, SENTINEL_ID);
    test(`GET ${pattern}`, async ({ adminPage }) => {
      test.setTimeout(ROUTE_TIMEOUT_MS);
      const res = await adminPage.request.get(`${baseUrl}${url}`, { timeout: ROUTE_TIMEOUT_MS });
      const html = await res.text();
      // /forbidden is the access-denied screen: the proxy serves it with a real 403 status.
      if (pattern === '/forbidden') expect(res.status(), `${pattern} status`).toBe(403);
      else expect(res.status(), `${pattern} status`).toBeLessThan(isDynamic ? 500 : 400);
      expect(html, `${pattern} rendered the error boundary`).not.toContain(ERROR_BOUNDARY_TEXT);
      if (html.includes(PLACEHOLDER_TEXT)) {
        const label = ROUTE_REGISTRY.get(pattern)?.label ?? '';
        expect(html, `${pattern} placeholder shows its label`).toContain(label.replace(/&/g, '&amp;'));
      }
    });
  }
});

test('a missing order answers 404 and shows the not found screen in the app (F-191)', async ({
  adminPage: page,
}) => {
  const res = await page.goto('/orders/does-not-exist');
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: "We couldn't find that record" })).toBeVisible();
  await expect(page).toHaveURL(`${baseUrl}/orders/does-not-exist`);
  await page.getByRole('link', { name: 'Back to Shipment orders' }).click();
  await expect(page).toHaveURL(/\/orders(\?|$)/);
});

test.describe('F8.2 legacy ?tab= URLs redirect', () => {
  for (const entry of LEGACY_TAB_REDIRECTS) {
    test(`${entry.source}?tab=${entry.tab} -> ${entry.destination}`, async ({ adminPage }) => {
      const res = await adminPage.request.get(`${baseUrl}${entry.source}?tab=${entry.tab}`, {
        maxRedirects: 0,
      });
      expect(res.status()).toBe(308);
      const location = res.headers()['location'] ?? '';
      expect(new URL(location, baseUrl).pathname).toBe(entry.destination);
    });
  }
});

test.describe('F8.3 access control', () => {
  test('admin sees Settings > Users; viewer sees only the master-data entries it can view', async ({
    adminPage,
    viewerPage,
  }) => {
    const settingsTrigger = (page: Page) =>
      page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: 'Settings', exact: true });
    await adminPage.goto('/dashboard');
    await expect(settingsTrigger(adminPage)).toBeVisible();
    await viewerPage.goto('/dashboard');
    await expect(viewerPage.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    // Settings also hosts Master Data (Products, Locations), which viewers can read, so the
    // menu shows; its admin entries must not.
    await settingsTrigger(viewerPage).click();
    await expect(viewerPage.getByRole('link', { name: 'Products', exact: true }).first()).toBeVisible();
    await expect(viewerPage.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0);
  });

  test('viewer opening /settings/users lands on the 403 page', async ({ viewerPage }) => {
    await viewerPage.goto('/settings/users');
    await expect(viewerPage).toHaveURL(/\/forbidden/);
    await expect(viewerPage.getByText(FORBIDDEN_TEXT).first()).toBeVisible();
  });

  test('viewer POST /api/tags is forbidden (same-origin request)', async ({ viewerPage }) => {
    await viewerPage.goto('/dashboard');
    const res = await viewerPage.request.post(`${baseUrl}/api/tags`, {
      headers: sameOrigin,
      data: { name: 'f8-viewer-tag', scope: 'order', color: 'blue' },
    });
    expect(res.status()).toBe(403);
    expect(await errorCode(res)).toBe('FORBIDDEN');
  });

  test('a cross-site POST is rejected (same-origin check)', async ({ adminPage }) => {
    await adminPage.goto('/dashboard');
    const res = await adminPage.request.post(`${baseUrl}/api/tags`, {
      headers: { Origin: 'https://evil.example', Referer: 'https://evil.example/' },
      data: { name: 'f8-no-csrf-tag', scope: 'order', color: 'blue' },
    });
    expect(res.status()).toBe(403);
    expect(await errorCode(res)).toBe('CSRF');
  });

  test('deactivating a user kills their open session on the next request', async ({ adminPage, browser }) => {
    const person = {
      email: `ks-test-${Date.now().toString(36)}@example.test`,
      password: `Kt-${randomBytes(12).toString('base64url')}9a`,
    };
    const id = await addUser(adminPage.request, person);
    const context = await browser.newContext();
    try {
      await loginViaApi(context.request, person);
      expect((await context.request.get(`${baseUrl}/api/me`)).status()).toBe(200);
      const off = await adminPage.request.post(`${baseUrl}/api/users/bulk-status`, {
        data: { ids: [id], isActive: false },
        headers: sameOrigin,
      });
      expect(off.ok(), await off.text()).toBe(true);
      expect((await context.request.get(`${baseUrl}/api/me`)).status()).toBe(401);
      // The browser asks for /login. That page forwards to the Portal, which may not be running.
      const page = await context.newPage();
      const toLogin = page.waitForRequest(
        (r) => r.isNavigationRequest() && r.url().startsWith(`${baseUrl}/login`),
      );
      await page.goto('/dashboard').catch(() => undefined);
      await toLogin;
    } finally {
      await context.close();
    }
  });
});
