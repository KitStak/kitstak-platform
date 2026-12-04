/**
 * Who the change password page is for.
 *
 *  - `forced`: an administrator set the password; it must be replaced before anything else.
 *  - `voluntary`: a signed in person with a password of their own who wants a new one (Account,
 *    "Change my password"). They type the current one, so their session stays signed in and only
 *    every other device is signed out. The emailed code flow (`/forgot-password`) is for people who
 *    are signed out: it signs every session out, this one included.
 *  - null: nothing to change here (no password yet): the Account page sets one.
 */
export type ChangePasswordMode = 'forced' | 'voluntary';

export function changePasswordMode(facts: {
  readonly mustChange: boolean;
  readonly hasPassword: boolean;
}): ChangePasswordMode | null {
  if (facts.mustChange) return 'forced';
  return facts.hasPassword ? 'voluntary' : null;
}

export interface ChangePasswordCopy {
  readonly title: string;
  readonly currentLabel: string;
  readonly submit: string;
  readonly wrongCurrent: string;
  readonly currentMissing: string;
  readonly sameAsCurrent: string;
}

export function changePasswordCopy(mode: ChangePasswordMode): ChangePasswordCopy {
  return mode === 'forced'
    ? {
        title: 'Choose a new password',
        currentLabel: 'Temporary password',
        submit: 'Save and continue',
        wrongCurrent: 'That is not the password you were given. Check it and try again.',
        currentMissing: 'Enter the password you were given.',
        sameAsCurrent: 'Choose a password that is different from the one you were given.',
      }
    : {
        title: 'Change your password',
        currentLabel: 'Current password',
        submit: 'Save new password',
        wrongCurrent: 'That is not your current password. Check it and try again.',
        currentMissing: 'Enter your current password.',
        sameAsCurrent: 'Choose a password that is different from your current one.',
      };
}
