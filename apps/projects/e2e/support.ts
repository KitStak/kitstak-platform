import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { localUrl } from '@kitstak/config/playwright/local-hosts';

/**
 * Sign in for the Projects browser suite, as admin@kitstak.io. It happens once per run and the
 * cookies are kept in `test-results/.auth` (Playwright empties that folder when a run starts),
 * because the auth server rate limits sign-ins and every spec shares it.
 */
const ORIGIN = (): string =>
  localUrl(
    process.env.E2E_AUTH_ORIGIN ?? process.env.E2E_BASE_URL ?? 'http://localhost:3400',
    'E2E_AUTH_ORIGIN or E2E_BASE_URL',
  );

type Cookie = Awaited<ReturnType<BrowserContext['cookies']>>[number];
const AUTH_FILE = path.join(__dirname, '..', 'test-results', '.auth', 'admin.json');
let session: Cookie[] | null = null;

/** The `kitstak` demo password: the one the WMS seed sets, since that seed makes the org's people. */
function kitstakPassword(): string {
  const typed = process.env.E2E_PASSWORD ?? process.env.SEED_PASSWORD;
  if (typed) return typed;
  const seed = path.join(__dirname, '..', '..', 'wms', 'src', 'server', 'db', 'seed', 'access.ts');
  const found = /DEFAULT_SEED_PASSWORD\s*=\s*'([^']+)'/.exec(readFileSync(seed, 'utf8'))?.[1];
  if (!found) throw new Error('Set E2E_PASSWORD: the WMS seed password was not found.');
  return found;
}

export async function signIn(page: Page): Promise<void> {
  // Optional: reuse a saved session (JSON cookie list) instead of signing in.
  const saved = process.env.E2E_COOKIES ?? AUTH_FILE;
  if (!session && existsSync(saved)) session = JSON.parse(readFileSync(saved, 'utf8')) as Cookie[];
  if (session) {
    await page.context().addCookies(session);
    return;
  }
  const response = await page.request.post('/api/auth/sign-in/email', {
    data: { email: 'admin@kitstak.io', password: kitstakPassword() },
    headers: { origin: ORIGIN() },
  });
  expect(response.ok(), `sign in answered ${response.status()}`).toBeTruthy();
  session = await page.context().cookies();
  mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  writeFileSync(AUTH_FILE, JSON.stringify(session));
}

/*
 * The server sends real rows and cards in the first HTML, so they show a moment before their keys
 * work, and a production build is quick enough for a spec to press a key in between.
 */

/** Waits until the app's page wide shortcuts (`c`) are on. */
export async function shortcutsOn(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as { __ksHydrated?: boolean }).__ksHydrated === true);
}

/** The task that has focus, or null. */
export const focusedKey = (page: Page): Promise<string | null> =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.taskKey ?? null);

/** Presses j on a fresh page until a task answers. The press that works must land on `taskKey`. */
export async function pressFirstJ(page: Page, taskKey: string | null): Promise<void> {
  await expect
    .poll(async () => {
      if ((await focusedKey(page)) === null) await page.keyboard.press('j');
      return focusedKey(page);
    })
    .not.toBeNull();
  expect(await focusedKey(page)).toBe(taskKey);
}
