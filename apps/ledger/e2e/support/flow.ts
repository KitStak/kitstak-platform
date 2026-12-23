/** Shared steps of the browser flows: screenshots per step, no sideways scroll, a person signed in, a small real photo. */
import { existsSync, statSync } from 'node:fs';
import { LOCAL_ONLY_PROXY } from '@kitstak/config/playwright/local-hosts';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  expect,
  newFlowContext,
  request,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from './test';
import { AUTH_STATE, BASE_URL, credentials } from './env';

let step = 0;

/** Starts the screenshot numbering again for a new flow. */
export function resetShots(): void {
  step = 0;
}

export async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  step += 1;
  // A page that is never idle (a request that stays open) is shot after 10 s instead of the navigation timeout.
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  const file = info.outputPath(`${String(step).padStart(2, '0')}-${name}.png`);
  // caret 'initial': Playwright otherwise hides the caret by writing an inline caret-color onto every input, and a page
  // still hydrating on a dev server then logs a React hydration mismatch for each (Radix's hidden inputs on /welcome).
  await page.screenshot({ path: file, fullPage: true, caret: 'initial' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}

export async function expectNoPageScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(1);
}

/**
 * A browser context signed in as one seeded person, with the project's viewport and colors. Each
 * person signs in once per run (the session is saved beside the owner's), so the sign in rate limit
 * is never hit across the four projects. `typed` is the password when the person comes from another
 * app's seed (northwind-robotics comes from the CRM seed).
 */
export async function signedIn(
  browser: Browser,
  info: TestInfo,
  email: string,
  typed?: string,
): Promise<BrowserContext> {
  const file = path.join(path.dirname(AUTH_STATE), `${email.replace(/[^a-z0-9]+/gi, '-')}.json`);
  const fresh = existsSync(file) && Date.now() - statSync(file).mtimeMs < 30 * 60_000;
  if (!fresh) {
    const password = typed ?? credentials().password;
    const api = await request.newContext({
      proxy: LOCAL_ONLY_PROXY,
      baseURL: BASE_URL,
      extraHTTPHeaders: { origin: BASE_URL },
    });
    const response = await api.post('/api/auth/sign-in/email', {
      data: { email, password, rememberMe: true },
      timeout: 120_000,
    });
    expect(response.ok(), `sign in as ${email} (HTTP ${response.status()})`).toBe(true);
    await mkdir(path.dirname(file), { recursive: true });
    await api.storageState({ path: file });
    await api.dispose();
  }
  const use = info.project.use;
  return newFlowContext(browser, {
    storageState: file,
    baseURL: BASE_URL,
    viewport: use.viewport ?? undefined,
    colorScheme: use.colorScheme ?? undefined,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    userAgent: use.userAgent,
  });
}

/** A small real PNG (a gray square), the "photo of the bill". */
export function photo(): Buffer {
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
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
