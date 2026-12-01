import { describe, expect, it } from 'vitest';
import { tokenTools } from './token-tools';

const ADMIN = { allowOrgScope: true, isAdmin: true, isLoaded: true };

describe('tokenTools', () => {
  it('always lets an admin switch to everyone, even with no tokens of their own', () => {
    expect(tokenTools({ ...ADMIN, count: 0 }).showOwnerToggle).toBe(true);
    expect(tokenTools({ ...ADMIN, isLoaded: false, count: 0 }).showOwnerToggle).toBe(true);
    expect(tokenTools({ ...ADMIN, count: 3 }).showOwnerToggle).toBe(true);
  });

  it('never offers it on the profile page or to a member', () => {
    expect(tokenTools({ ...ADMIN, allowOrgScope: false, count: 3 }).showOwnerToggle).toBe(false);
    expect(tokenTools({ ...ADMIN, isAdmin: false, count: 3 }).showOwnerToggle).toBe(false);
  });

  it('leaves the create button to the empty state', () => {
    expect(tokenTools({ ...ADMIN, count: 0 }).showNewToken).toBe(false);
    expect(tokenTools({ ...ADMIN, count: 1 }).showNewToken).toBe(true);
    expect(tokenTools({ ...ADMIN, isLoaded: false, count: 0 }).showNewToken).toBe(true);
  });
});
