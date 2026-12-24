/**
 * F-228: a page that reads data on the server names its permission check, as its API route does. A page
 * without one is listed here with the reason, so a new page has to pick one of the two.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '../../../src/app');
const READS = /from '@\/server\/(?:api\/db|repositories\/|domain\/|db\/)/;
const CHECKS = /\b(?:requirePagePermission|can)\(/;

const NO_CHECK: Readonly<Record<string, string>> = {
  '(app)/account/preferences/page.tsx': 'the signed in person reads their own settings',
  '(app)/dashboard/page.tsx': 'getLiveDashboard applies the rights card by card',
  '(app)/integrations/help/page.tsx': 'the public list of channels and carriers, no org data',
  '(auth)/reset-password/page.tsx': 'open before sign in, reads the password rules only',
};

const pages = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((file) => /(?:^|[\\/])page\.tsx$/.test(file))
  .map((file) => ({
    path: relative(APP, join(APP, file)).replaceAll('\\', '/'),
    source: readFileSync(join(APP, file), 'utf8'),
  }));

describe('pages that read data on the server', () => {
  it('name a permission check, or are listed with the reason', () => {
    const reading = pages.filter((page) => READS.test(page.source));
    expect(reading.length).toBeGreaterThan(10);
    const unchecked = reading.filter((page) => !CHECKS.test(page.source)).map((page) => page.path);
    expect(unchecked.sort()).toEqual(Object.keys(NO_CHECK).sort());
  });
});
