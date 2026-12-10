/**
 * SPEC 13 Playwright item 10, at 1440 and 390 wide, light and dark: time off asked for in My work,
 * approved, the shift shows the person out, and no attendance event.
 *
 * The phone clock test person (9909, linked to the e2e.clock login) has a published shift yesterday and
 * one today at MLT1 and never clocks in, so the day rollover has put a no call no show on yesterday
 * (support/time-off.ts). As that person: ask in My work for a full day off, yesterday through today, and
 * see the hours and the shifts it covers. As the MLT1 supervisor: approve it on Time off with "take off
 * the shift" checked. Then the schedule grid and Today show the person Out, Attendance has no event for
 * yesterday (and the rollover run again does not bring one back), and My work says Approved.
 */
import { expect, test, type Locator, type Page } from './support/test';
import { PHONE_AUTH_STATE, SUPERVISOR_AUTH_STATE } from './support/env';
import { contextAs } from './support/contexts';
import {
  arrangeTimeOffStory,
  clearTimeOffStory,
  liveEventsOn,
  runRollover,
  type TimeOffStory,
} from './support/time-off';

// The site clock: day pickers and "today" must agree with MLT1 (America/New_York).
test.use({ storageState: SUPERVISOR_AUTH_STATE, timezoneId: 'America/New_York', locale: 'en-US' });

let story: TimeOffStory | null = null;

test.afterEach(async () => {
  if (story && !process.env.E2E_KEEP_PEOPLE) await clearTimeOffStory(story);
  story = null;
});

const ordinal = (day: number): string => {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[day % 10] ?? 'th'}`;
};

/** The day button's name in the calendar, like `Tuesday, December 1st, 2026` (react-day-picker's PPPP). */
function dayLabel(date: string): RegExp {
  const at = new Date(`${date}T12:00:00Z`);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(at);
  return new RegExp(
    `^(Today, )?${part({ weekday: 'long' })}, ${part({ month: 'long' })} ${ordinal(at.getUTCDate())}, ${at.getUTCFullYear()}(, selected)?$`,
  );
}

/** Opens a day picker by its label and picks a day, going back a month when the day is in the last one. */
async function pickDay(page: Page, dialog: Locator, label: string, date: string): Promise<void> {
  await dialog.getByRole('button', { name: label }).click();
  const day = page.getByRole('button', { name: dayLabel(date) }).first();
  if (!(await day.isVisible())) await page.getByRole('button', { name: /previous month/i }).click();
  await day.click();
  await expect(page.getByRole('button', { name: dayLabel(date) })).toHaveCount(0);
}

/** No sideways scroll at this width. */
async function fitsWidth(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test('time off asked in My work and approved: the shift shows the person out and no attendance event', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  story = await arrangeTimeOffStory();
  const s = story;
  const phone = (testInfo.project.use.viewport?.width ?? 1440) < 768;

  // 1. Before: the rollover put a no call no show on yesterday.
  expect(await liveEventsOn(s, s.yesterday)).toEqual([{ kind: 'no_call_no_show', source: 'auto' }]);
  const attendanceUrl = `/attendance?site=${s.siteId}&from=${s.yesterday}&to=${s.yesterday}&state=all&person=${s.personId}`;
  await page.goto(attendanceUrl);
  await expect(page.getByTestId('attendance')).toBeVisible();
  await expect(page.getByTestId('attendance-event').filter({ hasText: s.personName })).toHaveCount(1);
  await expect(page.getByTestId('attendance-event').first()).toHaveAttribute('data-kind', 'no_call_no_show');

  // 2. The person asks in My work: a full day off, yesterday through today.
  const worker = await contextAs(browser, testInfo, PHONE_AUTH_STATE);
  const me = await worker.newPage();
  try {
    await me.goto('/me');
    const ask = me.getByTestId('ask-dialog');
    await expect(async () => {
      await me.getByTestId('me-ask-time-off').click();
      await expect(ask).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await expect(ask).toContainText('Ask for time off');
    await expect(ask.getByTestId('ask-type')).toContainText(s.ptoName);
    await pickDay(me, ask, 'First day off', s.yesterday);
    await pickDay(me, ask, 'Last day off', s.today);
    const preview = ask.getByTestId('ask-preview');
    await expect(preview).toContainText('2 work days, 16.00 hours');
    await expect(preview).toContainText('On the schedule those days');
    await expect(ask.getByTestId('ask-balance')).toContainText('Balance: 40.00 h now, 24.00 h after.');
    await ask
      .getByLabel('Anything your supervisor should know (optional)')
      .fill('Family emergency, I could not come in yesterday.');
    await ask.getByTestId('ask-save').click();
    await expect(ask).toBeHidden();
    const mine = me.getByTestId('my-time-off-request').first();
    await expect(mine).toContainText('Waiting');
    await expect(mine).toContainText(s.ptoName);
    await fitsWidth(me);

    // 3. The supervisor approves it on Time off, taking the person off today's shift.
    await page.goto('/time-off');
    const request = page.getByTestId('pending-request').filter({ hasText: s.personName });
    await expect(request).toHaveCount(1);
    await expect(request).toContainText('Family emergency');
    const decide = page.getByTestId('decide-dialog');
    // A click that lands before the page is interactive (a cold dev server) is tried again.
    await expect(async () => {
      await request.getByTestId('approve-request').click();
      await expect(decide).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await expect(decide).toContainText(`Approve ${s.personName}'s time off?`);
    const takeOff = decide.getByRole('checkbox', { name: `Take ${s.personName} off this shift` });
    await expect(takeOff).toBeChecked();
    await decide.getByTestId('decide-save').click();
    await expect(decide).toBeHidden();
    await expect(page.getByTestId('pending-request').filter({ hasText: s.personName })).toHaveCount(0);
    await fitsWidth(page);

    // 4. No attendance event for yesterday: the record is fixed at once, and the rollover leaves it so.
    expect(await liveEventsOn(s, s.yesterday)).toEqual([]);
    await page.goto(attendanceUrl);
    await expect(page.getByTestId('attendance')).toBeVisible();
    await expect(page.getByTestId('attendance-event')).toHaveCount(0);
    expect(runRollover(s.yesterday).added).toBe(0);
    expect(await liveEventsOn(s, s.yesterday)).toEqual([]);
    expect(await liveEventsOn(s, s.today)).toEqual([]);

    // 5. Today: the person is Out today with the kind of time off (the supervisor sees the type).
    await page.goto('/today');
    const outToday = page.getByTestId('today-out');
    await expect(outToday).toContainText(s.personName);
    await expect(outToday).toContainText(s.ptoName);
    await fitsWidth(page);

    // 6. The schedule: today's column shows the person Out.
    await page.goto(`/schedule?site=${s.siteId}&week=${s.weekStart}`);
    if (phone) {
      const dayOut = page.getByTestId('day-out').filter({ hasText: s.personName });
      await expect(dayOut.first()).toContainText(`${s.personName} (${s.ptoName})`);
    } else {
      const row = page
        .getByTestId('person-row')
        .filter({ has: page.getByTestId('person-handle').filter({ hasText: s.personName }) });
      await expect(row.getByTestId('grid-out').first()).toContainText(s.ptoName);
      // Taken off today's shift: the person has no chip on today any more, only the Out mark.
      await expect(page.getByTestId('publish')).toHaveText('Send changes');
    }
    await fitsWidth(page);

    // 7. My work: approved, and the balance went down by the two days.
    await me.reload();
    await expect(me.getByTestId('my-time-off-request').first()).toContainText('Approved');
    await expect(me.getByTestId('my-balance').filter({ hasText: s.ptoName })).toContainText('24.00');
  } finally {
    await worker.close();
  }
});
