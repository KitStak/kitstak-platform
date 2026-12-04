import { describe, expect, it } from 'vitest';
import { changePasswordCopy, changePasswordMode } from './mode';

describe('change password page mode', () => {
  it('an administrator-set password is a forced change', () => {
    expect(changePasswordMode({ mustChange: true, hasPassword: true })).toBe('forced');
  });

  it('a signed in person with their own password may change it here (no sign out)', () => {
    expect(changePasswordMode({ mustChange: false, hasPassword: true })).toBe('voluntary');
  });

  it('a person with no password has nothing to change here', () => {
    expect(changePasswordMode({ mustChange: false, hasPassword: false })).toBeNull();
  });

  it('the voluntary copy asks for the current password, not a temporary one', () => {
    expect(changePasswordCopy('voluntary').currentLabel).toBe('Current password');
    expect(changePasswordCopy('forced').currentLabel).toBe('Temporary password');
  });
});
