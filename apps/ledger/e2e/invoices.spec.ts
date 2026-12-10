/**
 * Flow 2 (docs/ledger/SPEC.md 14): make an invoice by hand with a taxed line, preview it, send it;
 * the PDF totals match what the screen and the books say; the view link opens with no login.
 *
 * The invoice: Copperline Coffee, 10 x $25.00 taxed at Austin 8.25% ($20.625 rounds half away from
 * zero to $20.63) plus 2 x $100.00 with no tax. Subtotal $450.00, tax $20.63, total $470.63.
 */
import { inflateSync } from 'node:zlib';
import { expect, newFlowContext, test } from './support/test';
import { BASE_URL } from './support/env';
import { one, resetToSeed } from './support/db';
import { expectNoPageScroll, resetShots, shot } from './support/flow';

const ORG = `(select id from core.organization where slug = 'kitstak')`;

/** The words drawn on the PDF's pages: every `<hex> Tj` of every content stream (as src/server/pdf/invoice.test.ts reads them). */
function drawn(bytes: Buffer): string {
  const raw = bytes.toString('latin1');
  let out = '';
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      content = match[1]!;
    }
    for (const word of content.matchAll(/<([0-9A-Fa-f]+)> Tj/g))
      out += `${Buffer.from(word[1]!, 'hex').toString('latin1')}\n`;
  }
  return out;
}

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('flow 2: an invoice made by hand with a taxed line is previewed, sent, adds up on the PDF, and its view link opens with no login', async ({
  page,
  context,
  browser,
}, info) => {
  await context
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
    .catch(() => undefined);

  // 1. Make it by hand.
  await page.goto('/invoices/new');
  await expect(page.getByTestId('invoice-editor')).toBeVisible();
  await page.getByRole('combobox', { name: 'Customer' }).click();
  await page.keyboard.type('Copperline');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Customer' })).toContainText('Copperline Coffee');
  await page.getByTestId('line-0-description').fill('Gift box assembly');
  await page.getByTestId('line-0-quantity').fill('10');
  await page.getByTestId('line-0-price').fill('25.00');
  await page.getByRole('combobox', { name: 'Line 1 tax rate' }).click();
  await page.getByRole('option', { name: /Texas: Austin 8\.25%/ }).click();
  await page.getByTestId('add-line').click();
  await page.getByTestId('line-1-description').fill('Rush handling');
  await page.getByTestId('line-1-quantity').fill('2');
  await page.getByTestId('line-1-price').fill('100.00');
  await page.getByRole('combobox', { name: 'Line 2 tax rate' }).click();
  await page.getByRole('option', { name: 'No tax' }).click();
  await expect(page.getByTestId('line-0-amount')).toContainText('$250.00');
  await expect(page.getByTestId('line-0-amount')).toContainText('tax $20.63');
  await expect(page.getByTestId('line-1-amount')).toContainText('$200.00');
  const totals = page.getByTestId('editor-totals');
  await expect(totals).toContainText('$450.00');
  await expect(totals).toContainText('$20.63');
  await expect(totals).toContainText('$470.63');
  await expectNoPageScroll(page);
  await shot(page, info, 'made-by-hand');

  // 2. Preview: the draft is saved and its PDF opens in a new tab.
  // Headless Chromium takes a PDF tab as a download, so the tab's own URL can stay blank: the request
  // the new tab makes is what proves the preview opened.
  const pdfRequest = context.waitForEvent('request', (request) =>
    /\/api\/v1\/invoices\/[0-9a-f-]{36}\/pdf$/.test(request.url()),
  );
  await page.getByTestId('preview-pdf').click();
  const previewUrl = (await pdfRequest).url();
  for (const tab of context.pages()) if (tab !== page) await tab.close();
  const previewed = await page.request.get(previewUrl);
  expect(previewed.ok()).toBe(true);
  expect(previewed.headers()['content-type']).toContain('application/pdf');
  const draftText = drawn(await previewed.body());
  for (const words of ['Copperline Coffee', 'Gift box assembly', '$470.63'])
    expect(draftText, `preview shows ${words}`).toContain(words);
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
  const id = new URL(previewUrl).pathname.split('/')[4]!;
  const draft = await one<{ status: string; total: string }>(
    `select status, total_cents::text as total from ledger.invoices where org_id = ${ORG} and id = $1`,
    [id],
  );
  expect(draft).toEqual({ status: 'draft', total: '47063' });

  // 3. Send it (email with the PDF and a view link).
  await expect(page.getByTestId('send-invoice')).toBeEnabled();
  await page.getByTestId('send-invoice').click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('$470.63');
  await expect(confirm).toContainText('ap@copperlinecoffee.example');
  await confirm.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page).toHaveURL(/\/invoices\/INV-\d+$/);
  const number = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!);
  await expect(page.getByTestId('invoice-detail')).toContainText(number);
  await expect(page.getByTestId('total')).toContainText('$470.63');
  await expect(page.getByTestId('balance')).toContainText('$470.63');
  await expectNoPageScroll(page);
  await shot(page, info, 'sent');

  // The books: sent, posted with AR $470.63 and $20.63 of sales tax, and an email queued with the PDF.
  const sent = await one<{
    status: string;
    subtotal: string;
    tax: string;
    total: string;
    entry: string | null;
  }>(
    `select status, subtotal_cents::text as subtotal, tax_cents::text as tax, total_cents::text as total, last_entry_id::text as entry from ledger.invoices where org_id = ${ORG} and id = $1`,
    [id],
  );
  expect(sent).toMatchObject({ status: 'sent', subtotal: '45000', tax: '2063', total: '47063' });
  expect(sent.entry).not.toBeNull();
  const posted = await one<{ ar: string; tax: string }>(
    `select coalesce(sum(l.debit_cents) filter (where a.system_key = 'ar'), 0)::text as ar, coalesce(sum(l.credit_cents) filter (where a.system_key = 'sales_tax'), 0)::text as tax
       from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = ${ORG} and l.entry_id = $1`,
    [sent.entry],
  );
  expect(posted).toEqual({ ar: '47063', tax: '2063' });
  const emails = await one<{ n: number }>(
    `select count(*)::int as n from ledger.emails where org_id = ${ORG} and entity_id = $1`,
    [id],
  );
  expect(emails.n).toBeGreaterThanOrEqual(1);

  // 4. The PDF of the sent invoice: its number and the same totals.
  const pdf = await page.request.get(`/api/v1/invoices/${id}/pdf`);
  expect(pdf.ok()).toBe(true);
  const text = drawn(await pdf.body());
  for (const words of [
    number,
    'Copperline Coffee',
    'Gift box assembly',
    'Rush handling',
    '$250.00',
    '$200.00',
    '$450.00',
    '$20.63',
    '$470.63',
  ])
    expect(text, `PDF shows ${words}`).toContain(words);

  // 5. The view link opens with no login.
  let prompted: string | null = null;
  page.once('dialog', (dialog) => {
    prompted = dialog.defaultValue();
    void dialog.accept();
  });
  await page.getByTestId('copy-link').click();
  await expect
    .poll(
      async () => prompted ?? (await page.evaluate(() => navigator.clipboard.readText().catch(() => ''))),
      { timeout: 30_000 },
    )
    .toMatch(/\/i\/[A-Za-z0-9_-]+$/);
  const link = prompted ?? (await page.evaluate(() => navigator.clipboard.readText()));
  const use = info.project.use;
  const stranger = await newFlowContext(browser, {
    storageState: { cookies: [], origins: [] },
    viewport: use.viewport ?? undefined,
    colorScheme: use.colorScheme ?? undefined,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    userAgent: use.userAgent,
  });
  try {
    const outside = await stranger.newPage();
    await outside.goto(new URL(new URL(link).pathname, BASE_URL).toString());
    const publicInvoice = outside.getByTestId('public-invoice');
    await expect(publicInvoice).toContainText(`Invoice ${number}`);
    await expect(publicInvoice).toContainText('For Copperline Coffee');
    await expect(outside.getByTestId('public-balance')).toContainText('$470.63');
    await expect(outside.getByTestId('app-shell')).toHaveCount(0);
    await expectNoPageScroll(outside);
    await shot(outside, info, 'view-link-no-login');
    const publicPdf = await outside.request.get(
      await outside
        .getByTestId('public-pdf')
        .getAttribute('href')
        .then((href) => new URL(href!, BASE_URL).toString()),
    );
    expect(publicPdf.ok()).toBe(true);
    expect(drawn(await publicPdf.body())).toContain('$470.63');
  } finally {
    await stranger.close();
  }
});
