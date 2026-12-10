/**
 * SPEC 13 Playwright item 5 and the Phase 3 definition of done: the tablet opens the time clock link
 * exactly once online, the network goes away, 5 punches are made, the page is reloaded with no
 * network and still opens, then the network comes back: each punch arrives once and the queue
 * empties. Needs a production build (`pnpm build && pnpm start`): offline hydration never works
 * under `next dev`.
 */
import { expect, test } from './support/test';
import { OFFLINE_A, OFFLINE_B, kioskPath, punchesOf, resetTestPeople } from './support/db';
import { expectDone, identify } from './support/kiosk';

const CACHE = 'crew-kiosk-v4';

test.beforeEach(async () => {
  await resetTestPeople();
});

test('offline: 5 punches, a reload with no network, then each punch arrives once', async ({
  page,
  context,
}) => {
  const link = await kioskPath();

  // The one and only online visit.
  await page.goto(link);
  await expect(page.getByTestId('kiosk-idle')).toBeVisible();
  await expect(page.getByTestId('kiosk-online')).toHaveText(/Online/);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 30_000,
  });
  // The worker keeps the page and its app files on first use (no second online visit needed).
  await page.waitForFunction(
    async (cacheName) => {
      const cache = await caches.open(cacheName);
      const keys = (await cache.keys()).map((request) => new URL(request.url).pathname);
      return (
        (await cache.match(location.href)) !== undefined &&
        keys.some((path) => path.startsWith('/_next/static/'))
      );
    },
    CACHE,
    { timeout: 30_000 },
  );

  await context.setOffline(true);
  await expect(page.getByTestId('kiosk-online')).toHaveText(/Offline/);

  // Person A: in, meal, end the meal, out. Person B: in. Five punches, all kept on the tablet.
  await identify(page, OFFLINE_A.number);
  await expect(page.getByTestId('kiosk-person')).toContainText('Saved on this tablet');
  await page.getByTestId('kiosk-clock-in').click();
  await expectDone(page, /^Clocked in at /);
  await identify(page, OFFLINE_A.number);
  await page.getByTestId('kiosk-meal').click();
  await expectDone(page, /^Meal break started at /);
  await identify(page, OFFLINE_A.number);
  await page.getByTestId('kiosk-break-end').click();
  await expectDone(page, /^Break ended at /);
  await identify(page, OFFLINE_A.number);
  await page.getByTestId('kiosk-clock-out').click();
  await expectDone(page, /^Clocked out at /);
  await identify(page, OFFLINE_B.number);
  await page.getByTestId('kiosk-clock-in').click();
  await expectDone(page, /^Clocked in at /);
  await expect(page.getByTestId('kiosk-queue')).toHaveText('5 punches waiting to send');

  const queuedRefs = await page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('kitstak-crew-kiosk');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction('queue', 'readonly').objectStore('queue').getAll();
          read.onerror = () => reject(read.error);
          read.onsuccess = () => {
            resolve((read.result as { clientRef: string }[]).map((row) => row.clientRef));
            open.result.close();
          };
        };
      }),
  );
  expect(queuedRefs).toHaveLength(5);
  expect(await punchesOf(OFFLINE_A)).toHaveLength(0);

  // Reload with no network: the page still opens with the keypad, says Offline, and keeps the queue.
  await page.reload();
  await expect(page.getByTestId('kiosk-number')).toBeVisible();
  await expect(page.getByTestId('kiosk-online')).toHaveText(/Offline/);
  await expect(page.getByTestId('kiosk-queue')).toHaveText('5 punches waiting to send');

  // The network is back: the queue is sent oldest first and empties.
  await context.setOffline(false);
  await expect(page.getByTestId('kiosk-queue')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('kiosk-online')).toHaveText(/Online/);

  const a = await punchesOf(OFFLINE_A);
  const b = await punchesOf(OFFLINE_B);
  expect(a.map((row) => row.kind)).toEqual(['in', 'break_start', 'break_end', 'out']);
  expect(b.map((row) => row.kind)).toEqual(['in']);
  const stored = [...a, ...b].map((row) => row.clientRef);
  expect(stored).toHaveLength(5);
  expect(new Set(stored).size).toBe(5);
  expect([...stored].sort()).toEqual([...queuedRefs].sort());
});
