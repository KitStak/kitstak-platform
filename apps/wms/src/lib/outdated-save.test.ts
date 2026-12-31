import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api-client';
import { friendlyErrorMessage } from './grid-defs/facility/common';
import { isOutdatedSave } from './outdated-save';

const SRC = join(import.meta.dirname, '..');

const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({
    file: relative(SRC, join(SRC, file)).replaceAll('\\', '/'),
    text: readFileSync(join(SRC, file), 'utf8'),
  }));

describe('an outdated save', () => {
  it('is told from the other refusals with the same status', () => {
    const refused = (code: string) => new ApiError({ code, message: 'x', status: 409 });
    expect(isOutdatedSave(refused('CONFLICT'))).toBe(true);
    for (const code of ['INVALID_STATE', 'DUPLICATE', 'INSUFFICIENT_STOCK'])
      expect(isOutdatedSave(refused(code))).toBe(false);
    for (const other of [null, undefined, 'CONFLICT', new Error('CONFLICT')])
      expect(isOutdatedSave(other)).toBe(false);
  });

  it("leaves the server's sentence of any other refusal on the screen", () => {
    const message = 'Wave 12 of this rule is still running.';
    expect(friendlyErrorMessage({ code: 'INVALID_STATE', message })).toBe(message);
    expect(friendlyErrorMessage({ code: 'CONFLICT', message: 'stale' })).toMatch(/Reload and try again/);
  });

  it('is asked about in one place by every screen', () => {
    const byHand = sources
      .filter(({ file }) => !file.startsWith('server/') && !file.startsWith('app/api/'))
      .filter(({ text }) => /['"]CONFLICT['"]/.test(text))
      .map(({ file }) => file);
    expect(byHand).toEqual(['lib/outdated-save.ts']);
  });

  it('is the only thing the server uses the code for', () => {
    const thrown = sources.flatMap(({ file, text }) =>
      [...text.matchAll(/new (?:App|Domain)Error\(\s*'CONFLICT',\s*([^\n]*)/g)].map((m) => ({
        file,
        message: m[1] ?? '',
      })),
    );
    expect(thrown.length).toBeGreaterThan(10);
    const other = thrown.filter(
      ({ file, message }) =>
        // `conflictError` in this file passes on its own sentence, which says to reload.
        file !== 'server/api/errors.ts' &&
        !/Reload (it )?and try again|VERSION_REQUIRED_MESSAGE/.test(message),
    );
    expect(other).toEqual([]);
  });
});
