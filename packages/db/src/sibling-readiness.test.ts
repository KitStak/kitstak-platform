import { describe, expect, it, vi } from 'vitest';
import { crmReady, wmsReady } from './sibling-readiness';

describe('shared CRM and warehouse readiness', () => {
  it.each(['crm.items', 'crm.boards', 'crm.columns'])(
    'declines a partial CRM without %s',
    async (missing) => {
      expect(await crmReady(async (name) => name !== missing)).toBe(false);
    },
  );

  it('uses only the validated schema of the active warehouse', async () => {
    const exists = vi.fn(async () => true);
    expect(await wmsReady('unregistered', exists)).toBe(false);
    expect(exists).not.toHaveBeenCalled();
    const schema = 'wms_' + '1'.repeat(32);
    const tables = ['warehouses', 'shipment_orders'].map((name) => `"${schema}"."${name}"`);
    for (const missing of tables) {
      expect(await wmsReady(schema, async (name) => name !== missing)).toBe(false);
    }
    expect(await wmsReady(schema, async (name) => tables.includes(name))).toBe(true);
  });
});
