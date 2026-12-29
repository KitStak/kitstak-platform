import { describe, expect, test } from 'vitest';
import { REPOSITORY_SEED_PASSWORDS } from '@kitstak/db/seed-target';
import { parseResetArgs, resetPasswordProblems } from './password-reset';

const TARGET = { userId: 'u1', name: 'Dana Reyes', email: 'dana.reyes@example.com' };

describe('parseResetArgs', () => {
  test('takes one email, in lower case', () => {
    expect(parseResetArgs(['--email', ' Dana.Reyes@Example.com '])).toEqual({
      ok: true,
      email: 'dana.reyes@example.com',
    });
  });

  test.each([[[]], [['--email']], [['--email', 'dana']], [['dana.reyes@example.com']]])(
    'refuses %j',
    (argv) => {
      expect(parseResetArgs(argv).ok).toBe(false);
    },
  );

  test('refuses anything more, and does not repeat it', () => {
    const result = parseResetArgs(['--email', 'dana@example.com', '--password', 'typed-by-mistake']);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('typed-by-mistake');
  });
});

describe('resetPasswordProblems', () => {
  test.each(REPOSITORY_SEED_PASSWORDS.map((password) => [password]))(
    'refuses a demo password',
    (password) => {
      expect(resetPasswordProblems(password, TARGET)).toHaveLength(1);
    },
  );

  test('follows the sign up rules', () => {
    expect(resetPasswordProblems('short', TARGET).length).toBeGreaterThan(0);
    expect(resetPasswordProblems('violet harbor lantern 42', TARGET)).toEqual([]);
  });
});
