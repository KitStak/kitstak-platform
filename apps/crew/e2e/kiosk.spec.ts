/**
 * SPEC 13 Playwright item 4: the time clock at the door on a 1024 x 768 tablet. Identify by number
 * and PIN, clock in, switch area, meal break, clock out, in English and in Spanish; the idle lock;
 * 5 wrong PINs lock the person.
 */
import { expect, test } from './support/test';
import { KIOSK_EN, KIOSK_ES, KIOSK_LOCK, kioskPath, punchesOf, resetTestPeople } from './support/db';
import { expectDone, identify, tapDigits } from './support/kiosk';

let link = '';

test.beforeAll(async () => {
  link = await kioskPath();
});

test.beforeEach(async ({ page }) => {
  await resetTestPeople();
  await page.goto(link);
  await expect(page.getByTestId('kiosk-idle')).toBeVisible();
  await expect(page.getByTestId('kiosk-online')).toHaveText(/Online/);
});

test('number and PIN, clock in, switch area, meal break, clock out (English)', async ({ page }) => {
  await identify(page, KIOSK_EN.number);
  await expect(page.getByTestId('kiosk-hi')).toHaveText(`Hi ${KIOSK_EN.firstName}`);
  await expect(page.getByTestId('kiosk-state')).toHaveText('You are not clocked in.');
  // Only the buttons that fit someone who is not clocked in.
  await expect(page.getByTestId('kiosk-clock-out')).toHaveCount(0);
  await expect(page.getByTestId('kiosk-meal')).toHaveCount(0);

  await page.getByTestId('kiosk-change-area').click();
  await expect(page.getByTestId('kiosk-areas')).toBeVisible();
  await page.getByTestId('kiosk-areas').getByRole('button', { name: 'Pick and pack' }).click();
  await expect(page.getByTestId('kiosk-person')).toContainText('Pick and pack');
  await page.getByTestId('kiosk-clock-in').click();
  await expectDone(page, /^Clocked in at \d{1,2}:\d{2}\s[AP]M$/);

  await identify(page, KIOSK_EN.number);
  await expect(page.getByTestId('kiosk-state')).toContainText(/Working since .* on Pick and pack/);
  await expect(page.getByTestId('kiosk-clock-in')).toHaveCount(0);
  await page.getByTestId('kiosk-switch').click();
  await page.getByTestId('kiosk-areas').getByRole('button', { name: 'Shipping' }).click();
  await expectDone(page, /^Switched to Shipping at /);

  await identify(page, KIOSK_EN.number);
  await expect(page.getByTestId('kiosk-state')).toContainText('on Shipping');
  await page.getByTestId('kiosk-meal').click();
  await expectDone(page, /^Meal break started at /);

  await identify(page, KIOSK_EN.number);
  await expect(page.getByTestId('kiosk-state')).toContainText('On meal break since');
  await expect(page.getByTestId('kiosk-clock-out')).toHaveCount(0);
  await page.getByTestId('kiosk-break-end').click();
  await expectDone(page, /^Break ended at /);

  await identify(page, KIOSK_EN.number);
  await page.getByTestId('kiosk-clock-out').click();
  await expectDone(page, /^Clocked out at /);

  const punches = await punchesOf(KIOSK_EN);
  expect(punches.map((row) => row.kind)).toEqual(['in', 'switch', 'break_start', 'break_end', 'out']);
  expect(punches.every((row) => row.source === 'kiosk')).toBe(true);
  expect(new Set(punches.map((row) => row.clientRef)).size).toBe(5);
});

test('Spanish: the idle screen switches language, and a Spanish speaker clocks in and out in Spanish', async ({
  page,
}) => {
  await page.getByTestId('kiosk-language').click();
  await expect(page.getByTestId('kiosk-idle')).toContainText('Escriba su número');
  await expect(page.getByTestId('kiosk-online')).toHaveText(/En línea/);
  await page.getByTestId('kiosk-language').click();
  await expect(page.getByTestId('kiosk-idle')).toContainText('Type your number');

  await identify(page, KIOSK_ES.number);
  await expect(page.getByTestId('kiosk-hi')).toHaveText(`Hola ${KIOSK_ES.firstName}`);
  await expect(page.getByTestId('kiosk-state')).toHaveText('No ha marcado entrada.');
  await expect(page.getByTestId('kiosk-clock-in')).toHaveText('Marcar entrada');
  await page.getByTestId('kiosk-clock-in').click();
  await expectDone(page, /^Entrada marcada a las /);

  await identify(page, KIOSK_ES.number);
  await expect(page.getByTestId('kiosk-state')).toContainText('Trabajando desde las');
  await expect(page.getByTestId('kiosk-meal')).toHaveText('Empezar comida');
  await page.getByTestId('kiosk-meal').click();
  await expectDone(page, /^Comida empezada a las /);

  await identify(page, KIOSK_ES.number);
  await page.getByTestId('kiosk-break-end').click();
  await expectDone(page, /^Descanso terminado a las /);

  await identify(page, KIOSK_ES.number);
  await expect(page.getByTestId('kiosk-clock-out')).toHaveText('Marcar salida');
  await page.getByTestId('kiosk-clock-out').click();
  await expectDone(page, /^Salida marcada a las /);
  // Back at the idle screen the tablet speaks its own language again.
  await expect(page.getByTestId('kiosk-idle')).toContainText('Type your number');

  expect((await punchesOf(KIOSK_ES)).map((row) => row.kind)).toEqual([
    'in',
    'break_start',
    'break_end',
    'out',
  ]);
});

test('idle lock: an open person screen goes back to the clock after the idle time, with no punch', async ({
  page,
}) => {
  await identify(page, KIOSK_EN.number);
  await expect(page.getByTestId('kiosk-person')).toBeVisible();
  // The seeded tablet locks after 20 seconds with no touch.
  await expect(page.getByTestId('kiosk-idle')).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId('kiosk-person')).toHaveCount(0);
  expect(await punchesOf(KIOSK_EN)).toHaveLength(0);
});

test('5 wrong PINs lock the person, and the right PIN does not open them until the lock ends', async ({
  page,
}) => {
  await identify(page, KIOSK_LOCK.number, '1111');
  for (let left = 4; left >= 1; left -= 1) {
    if (left < 4) {
      await tapDigits(page, '1111');
      await page.getByTestId('kiosk-pin-pad-enter').click();
    }
    const tries = left === 1 ? '1 try left' : `${left} tries left`;
    await expect(page.getByTestId('kiosk-message')).toHaveText(`That PIN is not right. ${tries}.`);
    await expect(page.getByTestId('kiosk-pin')).toBeVisible();
  }
  await tapDigits(page, '1111');
  await page.getByTestId('kiosk-pin-pad-enter').click();
  await expect(page.getByTestId('kiosk-message')).toContainText('Too many wrong PINs. Try again after');
  await expect(page.getByTestId('kiosk-idle')).toBeVisible();

  // The right PIN now: still locked.
  await identify(page, KIOSK_LOCK.number);
  await expect(page.getByTestId('kiosk-message')).toContainText('Too many wrong PINs');
  await expect(page.getByTestId('kiosk-person')).toHaveCount(0);
  expect(await punchesOf(KIOSK_LOCK)).toHaveLength(0);
});
