import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { createVasService, updateVasService, listVasServices } from './catalog';
it.skipIf(!(await databaseReady()))('links a shared service without overwriting native pricing', async () => {
  const org = await createTestOrg('native-service');
  try {
    const owner = await org.member('owner');
    await org.query(
      "insert into core.catalog_entries(org_id,kind,code,name) values($1,'service','PACK','Packing')",
      [org.orgId],
    );
    const svc = await createVasService(owner, {
      name: 'Local pack',
      code: 'LCL',
      defaultPrice: '1.25',
      sharedCode: 'pack',
    });
    expect(svc.sharedCode).toBe('PACK');
    await expect(
      updateVasService(owner, svc.id, { previousSharedCode: 'PACK', sharedCode: 'BAD' }, svc.version),
    ).rejects.toThrow(/shared service code/i);
    const saved = (await listVasServices(owner)).find((x) => x.id === svc.id)!;
    expect(saved.sharedCode).toBe('PACK');
    expect(Number(saved.defaultPrice)).toBe(1.25);
  } finally {
    await org.destroy();
  }
});
