import { it, expect } from 'vitest';
import { CATALOG_UNITS, unitCode, warehouseUnit } from './units';
it('round trips native warehouse labels to canonical codes', () => {
  for (const code of CATALOG_UNITS)
    expect(unitCode(warehouseUnit(' ' + code.toUpperCase() + ' '))).toBe(code);
  expect(warehouseUnit('each')).toBe('Each');
  expect(unitCode('Each')).toBe('each');
});
it('preserves custom labels, symbols and pack sizes', () => {
  for (const label of ['pallet month', 'mL', 'ML', 'Case of 24', '__proto__', 'toString', 'Eaches']) {
    expect(unitCode(label)).toBe(label);
    expect(warehouseUnit(label)).toBe(label);
  }
});
