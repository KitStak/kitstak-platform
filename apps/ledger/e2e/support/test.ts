/**
 * The Playwright `test` every Ledger flow uses: the stock one, except that a dev server can no longer
 * reload or refresh a page while a flow is using it.
 *
 * Why: `next dev` (Turbopack) keeps a websocket at `/_next/hmr` open to every page. Its HMR version
 * moves whenever Turbopack reports a client update, and a page that subscribes with the version it
 * was rendered with after the version moved is told to reload ("HMR hash mismatch"). On this machine
 * that kept happening on a freshly started Ledger: each reload subscribed, the first update moved the
 * version again (the server logged "Compiled in 1ms" each time, with no file changed) and the page
 * reloaded without end, so the element under test was detached over and over (Phase 10, flow 4 on
 * /invoices/new?from=pulse, 1,059 reloads in one run).
 *
 * The socket still carries what the page needs to run in dev (it is how Turbopack serves code that
 * is compiled on first use), so it stays connected. Only the two messages that throw away the page a
 * flow is on are held back: `reloadPage` (a full reload) and `serverComponentChanges` (a refetch after
 * a source edit). The flows never edit source, and production has no such socket, so nothing a flow
 * checks depends on them.
 */
import {
  test as base,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
} from '@playwright/test';

/** The dev servers' live reload socket (Ledger and WMS run `next dev`). */
const DEV_RELOAD_SOCKET = /\/_next\/(hmr|webpack-hmr)(\?|$)/;
/** HMR_MESSAGE_SENT_TO_BROWSER values in next/dist/server/dev/hot-reloader-types.js. */
const PAGE_DISCARDING = new Set(['reloadPage', 'serverComponentChanges']);

function discardsPage(message: string | Buffer): boolean {
  if (typeof message !== 'string') return false;
  try {
    const parsed = JSON.parse(message) as { type?: unknown };
    return typeof parsed.type === 'string' && PAGE_DISCARDING.has(parsed.type);
  } catch {
    return false;
  }
}

/** Passes the dev socket through, minus the messages that reload or refresh the page under test. */
export async function withoutDevReloads(context: BrowserContext): Promise<BrowserContext> {
  await context.routeWebSocket(DEV_RELOAD_SOCKET, (page) => {
    const server = page.connectToServer();
    page.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (!discardsPage(message)) page.send(message);
    });
  });
  return context;
}

/** `browser.newContext` for flows that sign in as someone else, with the same dev socket rule. */
export async function newFlowContext(
  browser: Browser,
  options: BrowserContextOptions,
): Promise<BrowserContext> {
  return withoutDevReloads(await browser.newContext(options));
}

export const test = base.extend({
  context: async ({ context }, provide) => {
    await provide(await withoutDevReloads(context));
  },
});

export { expect, request } from '@playwright/test';
export type { Browser, BrowserContext, Locator, Page, TestInfo } from '@playwright/test';
