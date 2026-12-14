import { it, expect } from 'vitest';
import { databaseReady, createTestOrg } from './programs/test-support';
import { catalogKinds, listCatalog, writeCatalog } from './catalog';
it.skipIf(!(await databaseReady(['core.catalog_entries']))).each(catalogKinds)(
  'scopes and restores %s identities and deduplicates concurrent creates',
  async (kind) => {
    const a = await createTestOrg('catalog'),
      b = await createTestOrg('other-catalog');
    try {
      const change = { kind, code: ' qa_14 ', name: 'Cypress', archived: false, version: 0 };
      const [first, retry] = await Promise.all([
        writeCatalog(a.db, a, change),
        writeCatalog(a.db, a, change),
      ]);
      expect(first).toEqual(retry);
      expect(first.code).toBe('QA_14');
      expect(await listCatalog(b.db, b)).toEqual([]);
      await expect(writeCatalog(a.db, { ...a, userId: b.userId }, change)).rejects.toThrow('denied');
      const foreign = await writeCatalog(b.db, b, change);
      expect(foreign.id).not.toBe(first.id);
      await writeCatalog(a.db, a, { ...change, version: 1, archived: true });
      await expect(writeCatalog(a.db, a, change)).rejects.toThrow('conflict');
      const restored = await writeCatalog(a.db, a, { ...change, version: 2, name: 'Restored' });
      expect(restored.id).toBe(first.id);
      expect(
        await a.query('select version from core.catalog_history where org_id=$1 and entry_id=$2', [
          a.orgId,
          first.id,
        ]),
      ).toHaveLength(3);
    } finally {
      await a.destroy();
      await b.destroy();
    }
  },
);
