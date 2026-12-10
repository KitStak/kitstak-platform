import { describe, expect, it } from 'vitest';
import {
  BILLING_ONLY_ROLE,
  WAREHOUSE_ONLY_APPS,
  WAREHOUSE_ONLY_ROLE,
  isWarehouseOnlyRole,
  orgRoles,
} from './access-control';

describe('the warehouse only role', () => {
  it('is a Better Auth role with no organization powers, like billing', () => {
    expect(WAREHOUSE_ONLY_ROLE).toBe('warehouse');
    const warehouse = orgRoles[WAREHOUSE_ONLY_ROLE];
    expect(warehouse.statements).toEqual(orgRoles[BILLING_ONLY_ROLE].statements);
    expect(warehouse.authorize({ invitation: ['create'] }).success).toBe(false);
    expect(warehouse.authorize({ member: ['update'] }).success).toBe(false);
    expect(warehouse.authorize({ member: ['delete'] }).success).toBe(false);
    expect(warehouse.authorize({ organization: ['update'] }).success).toBe(false);
    // The admin role, for contrast, may invite.
    expect(orgRoles.admin.authorize({ invitation: ['create'] }).success).toBe(true);
  });

  it('opens the WMS and Crew only', () => {
    expect(WAREHOUSE_ONLY_APPS).toEqual(['wms', 'crew']);
  });

  it('is warehouse only alone or with billing, in any order and case', () => {
    expect(isWarehouseOnlyRole('warehouse')).toBe(true);
    expect(isWarehouseOnlyRole(' Warehouse ')).toBe(true);
    expect(isWarehouseOnlyRole('warehouse,billing')).toBe(true);
    expect(isWarehouseOnlyRole('billing, warehouse')).toBe(true);
  });

  it('is not warehouse only with any app role, when deactivated, or without the role', () => {
    for (const role of [
      'member,warehouse',
      'warehouse,viewer',
      'admin,warehouse',
      'owner,warehouse',
      'warehouse,guest',
    ]) {
      expect(isWarehouseOnlyRole(role), role).toBe(false);
    }
    expect(isWarehouseOnlyRole('deactivated:warehouse')).toBe(false);
    expect(isWarehouseOnlyRole('billing')).toBe(false);
    expect(isWarehouseOnlyRole('member')).toBe(false);
    expect(isWarehouseOnlyRole('')).toBe(false);
    expect(isWarehouseOnlyRole(null)).toBe(false);
    expect(isWarehouseOnlyRole(undefined)).toBe(false);
  });
});
