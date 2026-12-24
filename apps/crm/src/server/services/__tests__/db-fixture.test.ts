/**
 * The rule for a missing database (F-224, root CLAUDE.md): a DB suite fails in CI and is skipped,
 * with a warning, anywhere else. Needs no database: it points the helper at none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Nothing listens on port 1. */
const NO_ANSWER = 'postgres://postgres:postgres@127.0.0.1:1/none';

const ready = async (env: Readonly<Record<'DATABASE_URL' | 'CI' | 'REQUIRE_DB', string>>) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  const { databaseAvailable } = await import('./db-fixture');
  return databaseAvailable();
};

describe('a DB suite without a database', () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['CI=true', { CI: 'true', REQUIRE_DB: '' }],
    ['REQUIRE_DB=1', { CI: '', REQUIRE_DB: '1' }],
  ])('fails with %s', async (_name, env) => {
    await expect(ready({ ...env, DATABASE_URL: '' })).rejects.toThrow('DATABASE_URL is not set');
    await expect(ready({ ...env, DATABASE_URL: NO_ANSWER })).rejects.toThrow('the database does not answer');
  });

  it('is skipped with a warning anywhere else', async () => {
    const local = { CI: '', REQUIRE_DB: '' };
    expect(await ready({ ...local, DATABASE_URL: '' })).toBe(false);
    expect(await ready({ ...local, DATABASE_URL: NO_ANSWER })).toBe(false);
    expect(process.stderr.write).toHaveBeenCalledTimes(2);
    expect(process.stderr.write).toHaveBeenLastCalledWith(expect.stringContaining('DATABASE TESTS SKIPPED'));
  });
});
