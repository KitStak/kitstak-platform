import { expect, it } from 'vitest';
import { createProductSchema } from '@/server/domain/products';
it('normalizes a native warehouse unit without losing custom pack labels', () => {
  const sample = { clientId: 'qa', sku: 'qa', name: 'Probe' };
  expect(createProductSchema.parse({ ...sample, uom: 'eACH' }).uom).toBe('Each');
  expect(createProductSchema.parse({ ...sample, uom: 'Case of 12' }).uom).toBe('Case of 12');
});
