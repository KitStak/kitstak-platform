/**
 * Phase 4 (bills and payments) browser flow, docs/ledger/SPEC.md 14:
 *   flow 7: enter a bill with a photo as the bookkeeper; the bookkeeper cannot approve their own;
 *   approve it as the approver; pay it in a pay run.
 * Plus the seed's receipt match: the approver sees the over billed line flagged.
 * Each flow starts from a fresh Ledger seed of the kitstak org and saves a screenshot per step.
 */
import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, newFlowContext, request, test, type Browser, type BrowserContext, type Page, type TestInfo } from './support/test';
import { one, reseedLedger } from './support/db';
import { AUTH_STATE, BASE_URL, credentials } from './support/env';

let step = 0;

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  step += 1;
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const file = info.outputPath(`${String(step).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await info.attach(name, { path: file, contentType: 'image/png' });
}

async function expectNoPageScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(1);
}

/**
 * A browser context signed in as one seeded person, with the project's viewport and colors. Each
 * person signs in once per run (the session is saved beside the owner's), so the sign in rate limit
 * is never hit across the four projects.
 */
async function signedIn(browser: Browser, info: TestInfo, email: string): Promise<BrowserContext> {
  const file = path.join(path.dirname(AUTH_STATE), `${email.replace(/[^a-z0-9]+/gi, '-')}.json`);
  const fresh = existsSync(file) && Date.now() - statSync(file).mtimeMs < 30 * 60_000;
  if (!fresh) {
    const { password } = credentials();
    const api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { origin: BASE_URL } });
    const response = await api.post('/api/auth/sign-in/email', { data: { email, password, rememberMe: true }, timeout: 120_000 });
    expect(response.ok(), `sign in as ${email} (HTTP ${response.status()})`).toBe(true);
    await mkdir(path.dirname(file), { recursive: true });
    await api.storageState({ path: file });
    await api.dispose();
  }
  const use = info.project.use;
  return newFlowContext(browser, { storageState: file, baseURL: BASE_URL, viewport: use.viewport ?? undefined, colorScheme: use.colorScheme ?? undefined, isMobile: use.isMobile, hasTouch: use.hasTouch, userAgent: use.userAgent });
}

/** A small real PNG (a gray square), the "photo of the bill". */
function photo(): Buffer {
  const size = 24;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const rows = Buffer.alloc((size + 1) * size, 0xb0);
  for (let y = 0; y < size; y += 1) rows[y * (size + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test.beforeEach(() => {
  step = 0;
  reseedLedger();
});

test('flow 7: a bookkeeper enters a bill with a photo, the approver approves it, it is paid in a pay run', async ({ browser }, info) => {
  const bookkeeper = await signedIn(browser, info, 'finance@kitstak.io');
  const approver = await signedIn(browser, info, 'ops.manager@kitstak.io');
  const books = await bookkeeper.newPage();
  const approve = await approver.newPage();
  try {
    // 1. The bookkeeper enters the bill with a photo of it.
    await books.goto('/bills/new');
    await expect(books.getByTestId('bill-editor')).toBeVisible();
    await books.getByTestId('bill-file-input').setInputFiles({ name: 'ridgeway-bill.png', mimeType: 'image/png', buffer: photo() });
    await expect(books.getByTestId('bill-files').getByRole('img')).toBeVisible();
    await books.getByRole('combobox', { name: 'Vendor' }).click();
    await books.keyboard.type('Ridgeway');
    await books.keyboard.press('Enter');
    await books.getByTestId('bill-vendor-ref').fill('RP-E2E-7');
    await books.getByTestId('bill-line-0-description').fill('Corner boards, 2 cases');
    await books.getByTestId('bill-line-0-amount').fill('432.10');
    await expect(books.getByTestId('bill-total')).toContainText('$432.10');
    await expectNoPageScroll(books);
    await shot(books, info, 'bookkeeper-enters');
    await books.getByTestId('bill-submit').click();
    await expect(books).toHaveURL(/\/bills\/BILL-\d+$/);
    const number = decodeURIComponent(new URL(books.url()).pathname.split('/').pop()!);

    // 2. The bookkeeper cannot approve their own bill: no Approve button, and the screen says why.
    await expect(books.getByTestId('bill-approval-callout')).toContainText('Waiting for');
    await expect(books.getByTestId('bill-approve')).toHaveCount(0);
    await shot(books, info, 'bookkeeper-cannot-approve');

    // 3. The approver sees it waiting for them, with the photo, and approves it.
    await approve.goto('/bills');
    const row = approve.getByTestId('bill-row').filter({ hasText: number });
    await expect(row).toContainText('Waiting for you');
    await expectNoPageScroll(approve);
    await shot(approve, info, 'approver-queue');
    await row.getByRole('link', { name: number }).click();
    await expect(approve.getByTestId('bill-files').getByRole('img')).toBeVisible();
    await approve.getByTestId('bill-approve').click();
    await approve.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
    await expect(approve.getByTestId('bill-approve')).toHaveCount(0);
    await expect(approve.getByTestId('bill-approval-callout')).toHaveCount(0);
    await shot(approve, info, 'approver-approved');
    const approved = await one<{ status: string; approved_by: string | null; total: string }>(
      `select b.status, u.email as approved_by, b.total_cents::text as total from ledger.bills b left join core."user" u on u.id = b.approved_by
        where b.number = $1 and b.org_id = (select id from core.organization where slug = 'kitstak')`,
      [number],
    );
    expect(approved).toEqual({ status: 'approved', approved_by: 'ops.manager@kitstak.io', total: '43210' });

    // 4. The bookkeeper pays it in a pay run.
    await books.goto('/bills/pay');
    await books.getByRole('combobox', { name: 'Show bills due' }).click();
    await books.getByRole('option', { name: 'Everything approved' }).click();
    await books.getByRole('checkbox', { name: `Pay ${number}` }).click();
    await expect(books.getByTestId('pay-run-total')).toContainText('$432.10');
    await expectNoPageScroll(books);
    await shot(books, info, 'pay-run');
    await books.getByTestId('pay-run-submit').click();
    await books.getByTestId('pay-run-confirm').getByRole('textbox').fill('20417');
    await books.getByTestId('pay-run-confirm-submit').click();
    // The confirm dialog hides the list while it is open, so wait for the run to finish first
    // (the dialog closes only when the payments are saved), then for the paid bill to leave the list.
    await expect(books.getByTestId('pay-run-confirm')).toHaveCount(0);
    await expect(books.getByText('1 payment recorded, $432.10')).toBeVisible();
    await expect(books.getByRole('checkbox', { name: `Pay ${number}` })).toHaveCount(0);
    await shot(books, info, 'pay-run-done');
    const paid = await one<{ status: string; reference: string; method: string }>(
      `select b.status, p.reference, p.method from ledger.bills b join ledger.bill_payment_applications a on a.bill_id = b.id join ledger.bill_payments p on p.id = a.bill_payment_id
        where b.number = $1 and b.org_id = (select id from core.organization where slug = 'kitstak')`,
      [number],
    );
    expect(paid).toEqual({ status: 'paid', reference: '20417', method: 'check' });
    await books.goto(`/bills/${number}`);
    await expect(books.getByTestId('bill-payments')).toContainText('BP-');
    await shot(books, info, 'bill-paid');
  } finally {
    await bookkeeper.close();
    await approver.close();
  }
});

test('the approver sees the receipt match flag the seed bill that bills more than the warehouse received', async ({ browser }, info) => {
  const approver = await signedIn(browser, info, 'ops.manager@kitstak.io');
  const page = await approver.newPage();
  try {
    const flagged = await one<{ number: string }>(
      `select number from ledger.bills where vendor_ref = 'RP-5521' and org_id = (select id from core.organization where slug = 'kitstak')`,
    );
    await page.goto(`/bills/${flagged.number}`);
    await expect(page.getByTestId('receipt-flag')).toContainText('40 more than arrived');
    await expect(page.getByTestId('bill-checks')).toContainText('This warns; it does not block approval.');
    await expectNoPageScroll(page);
    await shot(page, info, 'receipt-flag');
  } finally {
    await approver.close();
  }
});
