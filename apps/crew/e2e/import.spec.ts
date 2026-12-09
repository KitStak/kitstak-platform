/**
 * SPEC 13 Playwright item 2, at 1440 and 390 wide, light and dark, as the MLT1 supervisor: bring agency
 * people in from a file, see the one bad row stop the import, fix it in the file and send it again,
 * bring them in and print their PIN slips. The numbers cross a digit (A8 to A19), so the slips prove
 * they count the way people do (A9 before A10), not as text.
 * Then a file whose page closed mid send: Past imports shows it Stopped with Retry and Discard, not
 * "Sending" forever. Each test starts from the seed snapshot (support/test.ts).
 */
import { SUPERVISOR_AUTH_STATE } from './support/env';
import { withDb } from './support/db';
import { expect, test, type Page } from './support/test';

test.use({ storageState: SUPERVISOR_AUTH_STATE });

const PEOPLE = Array.from({ length: 12 }, (_, index) => ({
  number: `A${index + 8}`,
  first: `Temp${index + 1}`,
}));

function peopleFile(badSite: boolean): string {
  const rows = PEOPLE.map((person, index) =>
    [
      person.number,
      person.first,
      'Filetest',
      'Brightway Staffing',
      badSite && index === 4 ? 'NOPE' : 'MLT1',
    ].join(','),
  );
  return ['employee_number,first_name,last_name,agency,site_code', ...rows].join('\r\n');
}

async function sendFile(page: Page, text: string): Promise<void> {
  await page.goto('/import');
  await page
    .getByTestId('import-file')
    .setInputFiles({ name: 'brightway-week-49.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
  await page.getByTestId('import-check').click();
  await expect(page.getByTestId('import-batch')).toBeVisible();
}

const count = (page: Page, label: string) =>
  page.getByTestId('import-counts').locator('div').filter({ hasText: label }).locator('span').nth(1);

test('import agency people, fix the bad row, bring them in and print PIN slips in number order', async ({
  page,
}) => {
  await sendFile(page, peopleFile(true));
  await expect(count(page, 'Errors')).toHaveText('1');
  await expect(page.getByText('There is no site with the code NOPE.')).toBeVisible();
  await expect(page.getByTestId('import-commit')).toBeDisabled();

  await sendFile(page, peopleFile(false));
  await expect(count(page, 'Errors')).toHaveText('0');
  await expect(count(page, 'New people')).toHaveText(String(PEOPLE.length));
  await page.getByTestId('import-commit').click();
  await expect(page.getByTestId('import-done')).toBeVisible();

  await page.getByTestId('import-pin-slips').click();
  const slips = page.getByTestId('pin-slip');
  await expect(slips).toHaveCount(PEOPLE.length);
  const names = (await slips.locator('p.text-lg').allTextContents()).map((name) => name.trim());
  expect(names).toEqual(PEOPLE.map((person) => `${person.first} Filetest`));
  for (const pin of await page.getByTestId('pin-slip-pin').allTextContents())
    expect(pin.trim()).toMatch(/^\d{4}$/);
});

test('a file left half sent shows Stopped with Retry and Discard, and Discard takes it away', async ({
  page,
}) => {
  await withDb(async (client) => {
    // What a closed page leaves: the batch made, no rows sent, nothing for an hour.
    await client.query(
      `insert into crew.import_batches (org_id, stream, file_name, file_size, header, mapping, options, created_by, created_at, updated_at)
       select o.id, 'people', 'closed-mid-send.csv', 120, '["first_name","last_name"]'::jsonb, '{"columns":["first_name","last_name"]}'::jsonb, '{}'::jsonb, u.id::uuid, now() - interval '1 hour', now() - interval '1 hour'
         from core.organization o, core."user" u where o.slug = 'kitstak' and u.email = 'j.okafor@kitstak.io'`,
    );
  });
  await page.goto('/import');
  const row = page.getByRole('row').filter({ hasText: 'closed-mid-send.csv' });
  await expect(row.getByText('Stopped')).toBeVisible();
  await expect(row.getByText('Sending')).toHaveCount(0);

  await row.getByTestId('import-retry').click();
  await expect(page.getByTestId('import-stopped')).toBeVisible();
  await expect(page.getByTestId('import-send-again')).toBeVisible();
  await page.getByTestId('import-stopped').getByTestId('import-discard').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click();
  await expect(page).toHaveURL(/\/import$/);
  await expect(page.getByRole('row').filter({ hasText: 'closed-mid-send.csv' })).toHaveCount(0);
});
