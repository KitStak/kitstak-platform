import { expect, it, vi } from 'vitest';
import { resolveAppAssignments } from '@kitstak/db/member-roles';
import { TEMPLATES } from '@kitstak/permissions/apps/wms';
import type { AppDb } from '@/server/api/db';
import { loadPermissions } from '@/server/auth/permissions';
import { deepRedactFor, restrictedExportColumns } from '@/server/repositories/roles-redaction';

vi.mock('@kitstak/db/member-roles', async (original) => ({
  ...(await original<typeof import('@kitstak/db/member-roles')>()),
  usesCoreRoles: () => true,
  resolveAppAssignments: vi.fn(),
}));

const db = {} as AppDb;
const user = { id: 'u', role: 'viewer', orgId: 'org', allClients: true } as const;
const profile = { warehouseIds: ['west'], clientIds: 'all' } as const;
const scopes = { warehouse: ['west'], client: 'all' } as const;
const row = {
  id: 'ok',
  payorAccountNumber: 'private',
  rateShoppingName: 'secret',
  'shipment.shipping_cost': 95,
};
const columns = Object.keys(row).map((key) => ({ key }));

for (const template of TEMPLATES) {
  it('T-08 ' + template.id + ' applies Core field denies to API rows and export columns', async () => {
    const role = { app: template.app, role: template.id, permissions: template.permissions, scopes };
    vi.mocked(resolveAppAssignments).mockResolvedValueOnce([role]);
    const visible = await loadPermissions(db, user, profile);
    expect(visible.permissions.size).toBeGreaterThan(0);
    expect(deepRedactFor(visible, row)).toEqual(row);
    expect(restrictedExportColumns(visible, columns)).toEqual(columns);

    vi.mocked(resolveAppAssignments).mockResolvedValueOnce([
      role,
      {
        app: 'wms',
        role: 'restricted',
        scopes,
        permissions: [],
        denies: ['wms.carrier_cost', 'wms.carrier_account_data', 'wms.rate_shopping_data'],
      },
    ]);
    const restricted = await loadPermissions(db, user, profile);
    expect(restricted.permissions).toEqual(visible.permissions);
    expect(deepRedactFor(restricted, row)).toEqual({
      id: 'ok',
      payorAccountNumber: null,
      rateShoppingName: null,
      'shipment.shipping_cost': null,
    });
    expect(restrictedExportColumns(restricted, columns)).toEqual([{ key: 'id' }]);
  });
}
