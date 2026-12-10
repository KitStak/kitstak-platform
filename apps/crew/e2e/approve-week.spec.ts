/**
 * SPEC 13 Playwright item 7, at 1440 and 390 wide, light and dark. The seeded MLT1 week (last week) waits
 * for approval with one forgotten clock out. As the MLT1 supervisor: open the week on Time, fix the missing
 * clock out with a reason, correct it once more and see the original struck through with who, when and why,
 * approve the week, then try a fix from a page opened before the approval and see the lock message. As
 * payroll: send the week to payroll, then reopen it with a reason and see the reopen message.
 * Each test starts from the seed snapshot (support/test.ts), so the week waits again for the next project.
 */
import { expect, test, type Page } from './support/test';
import { PAYROLL_AUTH_STATE, PAYROLL_EMAIL, SUPERVISOR_AUTH_STATE, SUPERVISOR_EMAIL } from './support/env';
import { contextAs, dateText, dayHeading } from './support/contexts';
import { ensureWaitingWeek, shiftEnd, userName, type MissingOut } from './support/weeks';

test.use({ storageState: SUPERVISOR_AUTH_STATE });

let story: MissingOut;
let supervisorName = '';
let payrollName = '';

// After the snapshot restore (a test fixture), so the week another project approved waits again.
test.beforeEach(async () => {
  story = await ensureWaitingWeek();
  supervisorName = await userName(SUPERVISOR_EMAIL);
  payrollName = await userName(PAYROLL_EMAIL);
});

const weekUrl = (week: MissingOut) => `/time?site=${week.siteId}&week=${week.weekStart}`;
const dayCard = (page: Page) =>
  page
    .getByTestId('card-day')
    .filter({ has: page.getByRole('heading', { name: dayHeading(story.workDate) }) });

test('fix a missing clock out with a reason, approve the week, a fix is refused, payroll reopens it', async ({
  page,
  browser,
}, testInfo) => {
  const fixAt = await shiftEnd(story);
  const correctedAt = await shiftEnd(story, 15);

  // 1. The week waits on one time card: the forgotten clock out.
  await page.goto(weekUrl(story));
  const status = page.getByTestId('time-status');
  await expect(status).toHaveAttribute('data-state', 'blocked');
  await expect(status).toContainText('One time card needs a fix before you can approve');
  await expect(status).toContainText(`${story.personName}, ${dateText(story.workDate)}: No clock out`);
  await page.getByTestId('time-fix-first').click();
  await expect(page).toHaveURL(new RegExp(`/time/${story.personId}`));

  // 2. Fix: add the clock out, with a reason.
  const day = dayCard(page);
  await expect(day).toContainText('No clock out');
  await day.getByTestId('fix-missing').click();
  const dialog = page.getByTestId('fix-dialog');
  await expect(dialog).toContainText('Add a missing punch');
  await expect(dialog.getByTestId('fix-kind')).toContainText('Clock out');
  await expect(dialog.getByTestId('fix-reason-code')).toContainText('Forgot to clock out');
  await dialog.getByTestId('fix-time').fill(fixAt.value);
  await dialog
    .getByTestId('fix-reason')
    .fill('Forgot to clock out at the end of the shift. The lead saw her leave.');
  await dialog.getByTestId('fix-save').click();
  await expect(dialog).toBeHidden();
  await expect(day).not.toContainText('No clock out');
  await expect(day).toContainText('Fixed once');
  const added = day.getByTestId('card-punch').filter({ hasText: 'Clock out' });
  await expect(added).toContainText(fixAt.text);
  await expect(added).toContainText('Added by a fix');

  // 3. The lead checked again: change the time. The first fix stays on record, struck through.
  await added.getByTestId('punch-fix-menu').click();
  await page.getByTestId('punch-fix-change').click();
  await expect(dialog).toContainText('Change this punch');
  await dialog.getByTestId('fix-time').fill(correctedAt.value);
  await dialog.getByTestId('fix-reason-code').click();
  await page.getByRole('option', { name: 'Wrong time' }).click();
  await dialog.getByTestId('fix-reason').fill('The lead checked the door camera. She left 15 minutes later.');
  await dialog.getByTestId('fix-save').click();
  await expect(dialog).toBeHidden();
  await expect(day).toContainText('Fixed 2 times');
  const old = day.getByTestId('card-punch-old').filter({ hasText: fixAt.text });
  await expect(old).toBeVisible();
  await expect(old.locator('.line-through').first()).toHaveText(fixAt.text);
  await expect(day.getByTestId('card-punch').filter({ hasText: 'Clock out' })).toContainText(
    correctedAt.text,
  );
  const history = day.getByTestId('card-history');
  await expect(history).toContainText('Fixes on this day');
  await expect(history).toContainText(
    new RegExp(`Changed by ${supervisorName}, \\w{3} \\d{1,2}, \\d{4}, \\d{1,2}:\\d{2}\\s[AP]M`),
  );
  await expect(history).toContainText(
    'Wrong time: The lead checked the door camera. She left 15 minutes later.',
  );
  await expect(history).toContainText(new RegExp(`Added by ${supervisorName}, `));
  await expect(history).toContainText('Forgot to clock out: Forgot to clock out at the end of the shift.');
  await expect(history.locator('.line-through').first()).toHaveText(`Clock out ${fixAt.text}`);

  // A second tab, still open on this time card from before the approval.
  const stale = await page.context().newPage();
  await stale.goto(page.url());
  await expect(dayCard(stale).getByTestId('fix-add')).toBeVisible();

  // 4. Approve the week (warnings ticked OK as is).
  await page.goto(weekUrl(story));
  await expect(status).toHaveAttribute('data-state', 'ready');
  await page.getByTestId('time-approve').click();
  const approve = page.getByTestId('approve-dialog');
  await expect(approve).toBeVisible();
  const tickAll = approve.getByTestId('approve-tick-all');
  if ((await tickAll.count()) > 0 && (await tickAll.textContent())?.includes('Tick all'))
    await tickAll.click();
  await approve.getByTestId('approve-confirm').click();
  await expect(approve).toBeHidden();
  await expect(status).toHaveAttribute('data-state', 'approved');
  await expect(status).toContainText('Approved and locked');
  await expect(status).toContainText(`${supervisorName} approved it on`);

  // 5. Try a fix on the locked week from the page opened before: refused, with the lock message.
  await dayCard(stale).getByTestId('fix-add').click();
  const staleDialog = stale.getByTestId('fix-dialog');
  await staleDialog.getByTestId('fix-time').fill(correctedAt.value);
  await staleDialog.getByTestId('fix-reason').fill('Trying a late change after the approval.');
  await staleDialog.getByTestId('fix-save').click();
  await expect(stale.getByText('That fix did not save')).toBeVisible();
  await expect(
    stale.getByText(
      `The week of ${dateText(story.weekStart)} is approved for payroll, so it is locked. Ask payroll to reopen it first.`,
    ),
  ).toBeVisible();
  await stale.reload();
  await expect(stale.getByTestId('card-locked')).toContainText(`${supervisorName} approved this week on`);
  await expect(stale.getByTestId('card-locked')).toContainText(
    'It is locked for payroll, so nobody can change a punch.',
  );
  await expect(stale.getByTestId('fix-add')).toHaveCount(0);
  await expect(stale.getByTestId('punch-fix-menu')).toHaveCount(0);
  await stale.close();

  // 6. Payroll sends the week, then reopens it with a reason.
  const payrollContext = await contextAs(browser, testInfo, PAYROLL_AUTH_STATE);
  try {
    const payroll = await payrollContext.newPage();
    await payroll.goto('/time/export');
    const weekSection = payroll
      .locator('section')
      .filter({ has: payroll.getByRole('heading', { name: `Week of ${dateText(story.weekStart)}` }) });
    const line = weekSection.getByTestId('export-week').filter({ hasText: story.siteName });
    await expect(line).toContainText('Ready to send');
    const check = line.getByTestId('export-week-check');
    await expect(check).toBeChecked();
    // Only this week goes in the file.
    for (const other of await payroll.getByTestId('export-week-check').all()) {
      if ((await other.getAttribute('id')) !== (await check.getAttribute('id')) && (await other.isChecked()))
        await other.click();
    }
    const download = payroll.waitForEvent('download');
    await payroll.getByTestId('export-download').click();
    expect((await download).suggestedFilename()).toMatch(/\.csv$/);

    await payroll.goto(weekUrl(story));
    const payrollStatus = payroll.getByTestId('time-status');
    await expect(payrollStatus).toHaveAttribute('data-state', 'approved');
    await expect(payrollStatus).toContainText(`${payrollName} sent it to payroll on`);
    await payroll.getByTestId('time-reopen').click();
    const reopen = payroll.getByTestId('reopen-dialog');
    await expect(reopen).toContainText('This week was sent to payroll on');
    await expect(reopen).toContainText('You will need a new export');
    await expect(reopen.getByTestId('reopen-confirm')).toBeDisabled();
    await reopen.getByTestId('reopen-reason').fill('The lead found a missed meal break to fix.');
    await reopen.getByTestId('reopen-confirm').click();
    await expect(reopen).toBeHidden();
    await expect(payroll.getByText('Week reopened')).toBeVisible();
    await expect(
      payroll.getByText(
        /^This week was sent to payroll on \w{3} \d{1,2}, \d{4}\. You will need a new export\.$/,
      ),
    ).toBeVisible();
    await expect(payrollStatus).not.toHaveAttribute('data-state', 'approved');
    await expect(payroll.getByTestId('time-reopened-note')).toContainText(`Reopened by ${payrollName} on`);
    await expect(payroll.getByTestId('time-reopened-note')).toContainText(
      'The lead found a missed meal break to fix.',
    );
  } finally {
    await payrollContext.close();
  }

  // 7. The supervisor sees the week open again: the time card can be fixed.
  await page.goto(`/time/${story.personId}?week=${story.workDate}`);
  await expect(page.getByTestId('card-locked')).toHaveCount(0);
  await expect(dayCard(page).getByTestId('fix-add')).toBeVisible();
});
