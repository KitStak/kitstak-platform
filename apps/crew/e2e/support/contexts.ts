/** A second signed in browser (another login) that keeps the project's screen size, theme and touch. */
import type { Browser, BrowserContext, TestInfo } from '@playwright/test';

export async function contextAs(
  browser: Browser,
  testInfo: TestInfo,
  storageState: string,
): Promise<BrowserContext> {
  const use = testInfo.project.use;
  return browser.newContext({
    baseURL: use.baseURL,
    viewport: use.viewport,
    colorScheme: use.colorScheme,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    deviceScaleFactor: use.deviceScaleFactor,
    userAgent: use.userAgent,
    timezoneId: use.timezoneId,
    locale: use.locale,
    storageState,
  });
}

/** The weekday heading of a time card day, like `Wednesday, Nov 25`. */
export const dayHeading = (date: string): string =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`));

/** `Nov 22, 2026`, the way Crew writes a date. */
export const dateText = (date: string): string =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`));
