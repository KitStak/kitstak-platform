/** Small steps on the time clock at the door: type a number, type a PIN, close the done screen. */
import { expect, type Page } from '@playwright/test';
import { PIN } from './env';

/** Taps digits on the pad that is on screen. */
export async function tapDigits(page: Page, digits: string): Promise<void> {
  for (const digit of digits) await page.getByTestId(`key-${digit}`).click();
}

/** From the idle screen: number, Next, PIN, Next. Lands on the person screen (or a message). */
export async function identify(page: Page, number: string, pin: string = PIN): Promise<void> {
  await expect(page.getByTestId('kiosk-idle')).toBeVisible();
  await tapDigits(page, number);
  await page.getByTestId('kiosk-number-enter').click();
  await expect(page.getByTestId('kiosk-pin')).toBeVisible();
  await tapDigits(page, pin);
  await page.getByTestId('kiosk-pin-pad-enter').click();
}

/** Checks the done screen text, then taps OK back to the idle screen. */
export async function expectDone(page: Page, text: RegExp | string): Promise<void> {
  await expect(page.getByTestId('kiosk-done-text')).toHaveText(text);
  await page.getByTestId('kiosk-done-close').click();
  await expect(page.getByTestId('kiosk-idle')).toBeVisible();
}
