import { expect, it } from 'vitest';
import { parseOrgRole } from './permissions';

it('rejects mixed deactivation markers and inherited keys', () => {
  expect(parseOrgRole('owner, Deactivated:member')).toBeNull();
  expect(parseOrgRole(' deactivated:admin,member')).toBeNull();
  expect(parseOrgRole('constructor')).toBeNull();
});
