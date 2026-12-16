import { expect, it } from 'vitest';
import {
  coveringAssignments,
  effectivePermissions,
  fieldDenies,
  type RoleAssignment,
  type ScopeValue,
} from '../src';
const read = 'wms.products.view';
const write = 'wms.products.edit';
const scope = { warehouse: ['a', 'b'], client: ['x', 'y'] };
const grant = (warehouse: ScopeValue, client: ScopeValue, permissions = [read]): RoleAssignment => ({
  app: 'wms',
  role: 'custom',
  permissions,
  scopes: { warehouse, client },
});
const holds = (rows: RoleAssignment[]) =>
  effectivePermissions({ assignments: coveringAssignments(rows, scope) }, 'wms');

it('combines grants by permission across disjoint warehouses or clients', () => {
  expect(holds([grant(['a'], 'all', [read, write]), grant(['b'], 'all')])).toEqual(new Set([read]));
  expect(holds([grant('all', ['x']), grant('all', ['y'])])).toEqual(new Set([read]));
  expect(holds([grant(['a'], ['x']), grant(['a'], ['y']), grant(['b'], 'all')])).toEqual(new Set([read]));
});
it('never exchanges scope dimensions or permissions, or removes a field denial', () => {
  const rows = [grant(['a'], ['x']), grant(['b'], ['y']), { ...grant('all', ['z']), denies: ['wms.cost'] }];
  expect(holds(rows)).toEqual(new Set());
  expect(holds([grant(['a'], 'all', [write]), grant(['b'], 'all')])).toEqual(new Set());
  const assignments = coveringAssignments(rows, { warehouse: ['a'], client: ['x'] });
  expect(effectivePermissions({ assignments }, 'wms')).toEqual(new Set([read]));
  expect(fieldDenies({ assignments }, 'wms')).toEqual(['wms.cost']);
});
it('denies missing scope dimensions and finite grants for unbounded reads', () => {
  expect(holds([{ ...grant('all', 'all'), scopes: { warehouse: 'all' } }])).toEqual(new Set());
  const assignments = coveringAssignments([grant('all', ['x'])], { warehouse: ['a'], client: 'all' });
  expect(effectivePermissions({ assignments }, 'wms')).toEqual(new Set());
});
