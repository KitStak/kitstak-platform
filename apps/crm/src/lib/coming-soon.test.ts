/**
 * UX-08: a working screen offers what works. No CRM screen lists a feature that is not built as
 * "Coming soon"; it is added to the screen when it ships.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..');

const screens = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
  (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
);

describe('screens offer only what works (UX-08)', () => {
  it('has no "Coming soon" label', () => {
    expect(screens.length).toBeGreaterThan(100);
    const found = screens.filter((file) => /coming soon/i.test(readFileSync(path.join(SRC, file), 'utf8')));
    expect(found).toEqual([]);
  });
});
