/**
 * SPEC 13 Playwright item 6: the phone clock at /clock, 390 wide, signed in as a login linked to a
 * person at MLT1 (fence pin, 150 m). The location is mocked inside and outside the fence, in `flag`
 * mode (the punch is saved and flagged) and `block` mode (the punch is refused outside).
 */
import { expect, test, type BrowserContext, type Page } from './support/test';
import { PHONE, fenceOf, punchesOf, resetTestPeople, setFenceMode } from './support/db';

let fence = { lat: 0, lng: 0, radiusM: 150 };
let modeBefore = 'flag';

async function placePhone(context: BrowserContext, where: 'inside' | 'outside'): Promise<void> {
  // About 2.2 km north of the pin when outside.
  const lat = where === 'inside' ? fence.lat : fence.lat + 0.02;
  await context.setGeolocation({ latitude: lat, longitude: fence.lng, accuracy: 10 });
}

async function openClock(page: Page): Promise<void> {
  await page.goto('/clock');
  await expect(page.getByTestId('phone-clock')).toBeVisible();
}

test.beforeAll(async () => {
  fence = await fenceOf();
  modeBefore = await setFenceMode('flag');
});

test.afterAll(async () => {
  await setFenceMode(modeBefore as 'off' | 'flag' | 'block');
});

test.beforeEach(async ({ context }) => {
  await resetTestPeople();
  await context.grantPermissions(['geolocation']);
});

test('flag mode: outside the fence the punch is saved and flagged, inside it is plain', async ({
  page,
  context,
}) => {
  await setFenceMode('flag');
  await placePhone(context, 'outside');
  await openClock(page);
  await expect(page.getByTestId('phone-state')).toContainText('You are not clocked in.');
  await page.getByTestId('phone-clock-in').click();
  const notice = page.getByTestId('phone-notice');
  await expect(notice).toContainText(
    /^Clocked in at .*You are 2\.2 km from .*Your supervisor will see this\./,
  );
  await expect(page.getByTestId('phone-clock-out')).toBeVisible();

  await placePhone(context, 'inside');
  await page.getByTestId('phone-clock-out').click();
  await expect(notice).toHaveText(/^Clocked out at \d{1,2}:\d{2}\s[AP]M$/);

  const punches = await punchesOf(PHONE);
  expect(punches.map((row) => [row.kind, row.source, row.insideFence])).toEqual([
    ['in', 'phone', false],
    ['out', 'phone', true],
  ]);
  expect(punches[0]!.distanceM).toBeGreaterThan(2000);
  expect(punches[1]!.distanceM).toBeLessThanOrEqual(fence.radiusM);
});

test('block mode: outside the fence the punch is refused, inside it is saved', async ({ page, context }) => {
  await setFenceMode('block');
  await placePhone(context, 'outside');
  await openClock(page);
  await page.getByTestId('phone-clock-in').click();
  const notice = page.getByTestId('phone-notice');
  await expect(notice).toContainText(/You are 2\.2 km from .*Clock in when you get there\./);
  await expect(page.getByTestId('phone-clock-in')).toBeVisible();
  expect(await punchesOf(PHONE)).toHaveLength(0);

  await placePhone(context, 'inside');
  await page.getByTestId('phone-clock-in').click();
  await expect(notice).toHaveText(/^Clocked in at /);
  await page.getByTestId('phone-clock-out').click();
  await expect(notice).toHaveText(/^Clocked out at /);

  const punches = await punchesOf(PHONE);
  expect(punches.map((row) => [row.kind, row.insideFence])).toEqual([
    ['in', true],
    ['out', true],
  ]);
});
