import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@kitstak/permissions/registry';
import { UNCHECKED_PERMISSIONS } from './permission-labels';

describe('permissions that nothing checks yet (AZ-10, AF-76)', () => {
  it('marks in the matrix exactly the CRM permissions the registry marks unchecked', () => {
    const registry = PERMISSIONS.filter((def) => def.unchecked)
      .flatMap((def) => def.today)
      .filter((name) => name.startsWith('crm '))
      .map((name) => name.slice(4));
    expect([...UNCHECKED_PERMISSIONS].sort()).toEqual(registry.sort());
  });
});
