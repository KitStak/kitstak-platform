/**
 * The sentence a sign in form shows for a refused answer of Better Auth (MAINT-07).
 *
 * Better Auth answers `{ code, message }` with a status of its own and not the shared API error, so
 * these forms do not go through `readApiError`. Every app asks this function instead. No server
 * code is imported here: the forms run in the browser.
 */
export interface AuthFailure {
  readonly code?: string;
  readonly message?: string;
  readonly status?: number;
}

export interface AuthErrorWords {
  /** Shown for too many tries, whatever the code. */
  readonly tooManyTries?: string;
  /** Sentences an app words in its own way, by code. */
  readonly byCode?: Readonly<Record<string, string>>;
}

const FALLBACK = 'Something went wrong. Please try again.';
const TOO_MANY_TRIES = 'Too many attempts. Wait a minute, then try again.';

const USER_EXISTS = 'An account with this email already exists. Sign in instead.';

const BY_CODE: Readonly<Record<string, string>> = {
  INVALID_EMAIL_OR_PASSWORD: 'That email and password don’t match. Check them and try again.',
  USER_ALREADY_EXISTS: USER_EXISTS,
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: USER_EXISTS,
  PASSWORD_TOO_SHORT: 'Your password is too short.',
  PASSWORD_TOO_LONG: 'Your password is too long.',
  INVALID_TOKEN: 'This reset link is invalid or has expired. Request a new one.',
  EMAIL_NOT_VERIFIED: 'Verify your email address before signing in.',
};

export function authErrorMessage(error: AuthFailure | null | undefined, words: AuthErrorWords = {}): string {
  if (!error) return FALLBACK;
  if (error.status === 429) return words.tooManyTries ?? TOO_MANY_TRIES;
  const byCode = new Map(Object.entries({ ...BY_CODE, ...words.byCode }));
  return byCode.get(error.code ?? '') ?? (error.message || FALLBACK);
}
