import { describe, expect, it } from 'vitest';
import { authErrorMessage } from './auth-error-message';
import { INVALID_CREDENTIALS_CODE } from './password-policy-plugin';

const GENERIC = 'Something went wrong. Please try again.';

describe('authErrorMessage', () => {
  it('says what a known code means', () => {
    expect(authErrorMessage({ code: INVALID_CREDENTIALS_CODE, message: 'Invalid email or password' })).toBe(
      'That email and password don’t match. Check them and try again.',
    );
    expect(authErrorMessage({ code: 'INVALID_TOKEN' })).toMatch(/expired/);
  });

  it('answers too many tries before it looks at the code', () => {
    expect(authErrorMessage({ status: 429, code: INVALID_CREDENTIALS_CODE })).toMatch(/Too many attempts/);
    expect(authErrorMessage({ status: 429 }, { tooManyTries: 'Wait 1 minute.' })).toBe('Wait 1 minute.');
  });

  it('shows the sentence of the server for a code it does not know, and a general one without any', () => {
    expect(authErrorMessage({ code: 'NEW_CODE', message: 'Custom' })).toBe('Custom');
    expect(authErrorMessage({ code: 'constructor', message: 'Custom' })).toBe('Custom');
    expect(authErrorMessage({ message: '' })).toBe(GENERIC);
    expect(authErrorMessage(null)).toBe(GENERIC);
  });

  it('lets an app word a code in its own way and keeps the rest', () => {
    const words = { byCode: { INVALID_EMAIL: 'Enter a valid work email.' } };
    expect(authErrorMessage({ code: 'INVALID_EMAIL' }, words)).toBe('Enter a valid work email.');
    expect(authErrorMessage({ code: 'PASSWORD_TOO_LONG' }, words)).toBe('Your password is too long.');
  });
});
