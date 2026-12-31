import { describe, expect, it } from 'vitest';
import { authErrorMessage } from './form-parts';

// The Portal is the front door, so it words these in its own way over the shared function.
describe('authErrorMessage', () => {
  it('keeps the words of the Portal', () => {
    expect(authErrorMessage({ code: 'INVALID_EMAIL_OR_PASSWORD' })).toBe(
      'That email and password do not match. Check them and try again.',
    );
    expect(authErrorMessage({ code: 'USER_ALREADY_EXISTS' })).toMatch(/Sign in to keep going/);
    expect(authErrorMessage({ code: 'PASSWORD_TOO_SHORT' })).toMatch(/^Use at least \d+ characters\.$/);
    expect(authErrorMessage({ code: 'EMAIL_NOT_VERIFIED' })).toBe(
      'Verify your email address before signing in.',
    );
  });

  it('says how long to wait after too many tries', () => {
    expect(authErrorMessage({ status: 429 })).toBe('Too many tries. Wait 10 minutes and try again.');
    expect(authErrorMessage({ status: 429 }, 1)).toBe('Too many tries. Wait 1 minute and try again.');
  });
});
