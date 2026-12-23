import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { createProject, getProjectDetail } from './projects';
import { createMaterial, deleteMaterial, listMaterials, updateMaterial } from './materials';

// FB-01: with no WMS, a project still plans its materials by hand. Nothing here touches stock.
it.skipIf(!(await databaseReady(['pm.material_requirements'])))(
  'keeps a manual material list per project, scoped to the org and to project access',
  async () => {
    const org = await createTestOrg('materials');
    const other = await createTestOrg('materials-other');
    try {
      const owner = await org.member('owner');
      const viewer = await org.member('viewer');
      const outsider = await other.member('owner');
      // The test org has no WMS entitlement and no warehouse: the list must not need either.
      expect(
        await org.query("select 1 from core.entitlements where org_id=$1 and module='wms'", [org.orgId]),
      ).toEqual([]);
      const project = await createProject(owner, { key: 'MAT', name: 'Kitting run', visibility: 'org' });
      const hidden = await createProject(owner, { key: 'HID', name: 'Private', visibility: 'private' });

      const cartons = await createMaterial(owner, project.id, {
        name: '  Shipping   cartons ',
        quantity: '250.5',
        unit: 'each',
        sku: 'CTN-12',
        neededBy: '2027-02-01',
      });
      expect(cartons).toMatchObject({
        name: 'Shipping cartons',
        quantity: '250.5',
        unit: 'each',
        sku: 'CTN-12',
        neededBy: '2027-02-01',
        status: 'needed',
      });
      const tape = await createMaterial(owner, project.id, { name: 'Tape', quantity: 12, neededBy: '' });
      expect(tape.unit).toBe('each');
      // An empty date means no date.
      expect(tape.neededBy).toBeNull();
      expect((await getProjectDetail(owner, { id: project.id })).materials.map((m) => m.name)).toEqual([
        'Shipping cartons',
        'Tape',
      ]);

      expect(await updateMaterial(owner, tape.id, { status: 'ordered', quantity: '20' })).toMatchObject({
        status: 'ordered',
        quantity: '20',
      });
      for (const bad of [
        { name: 'x', quantity: '0' },
        { name: 'x', quantity: '-1' },
        { name: 'x', quantity: '1.2345' },
        { name: 'x', quantity: 'ten' },
        { name: '   ', quantity: '1' },
        { name: 'x', quantity: '1', neededBy: 'soon' },
        { name: 'x', quantity: '1', status: 'reserved' as never },
      ])
        await expect(createMaterial(owner, project.id, bad)).rejects.toMatchObject({ code: 'VALIDATION' });

      // A person who can only read the project sees the list and cannot change it.
      expect(await listMaterials(viewer, project.id)).toHaveLength(2);
      await expect(createMaterial(viewer, project.id, { name: 'Nope', quantity: 1 })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(updateMaterial(viewer, tape.id, { status: 'on_hand' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(deleteMaterial(viewer, tape.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      // A project the person cannot see, and another organization, read as not found.
      const secret = await createMaterial(owner, hidden.id, { name: 'Secret', quantity: 1 });
      await expect(listMaterials(viewer, hidden.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(updateMaterial(viewer, secret.id, { name: 'Seen' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      for (const attempt of [
        () => listMaterials(outsider, project.id),
        () => createMaterial(outsider, project.id, { name: 'Theirs', quantity: 1 }),
        () => updateMaterial(outsider, tape.id, { name: 'Theirs' }),
        () => deleteMaterial(outsider, tape.id),
      ])
        await expect(attempt()).rejects.toMatchObject({ code: 'NOT_FOUND' });

      await deleteMaterial(owner, cartons.id);
      expect((await listMaterials(owner, project.id)).map((m) => m.name)).toEqual(['Tape']);
      await expect(updateMaterial(owner, cartons.id, { name: 'Back' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(
        await org.query(
          "select verb from pm.activity where org_id=$1 and entity_type='material' and project_id=$2 order by created_at, verb",
          [org.orgId, project.id],
        ),
      ).toEqual([
        { verb: 'material.created' },
        { verb: 'material.created' },
        { verb: 'material.updated' },
        { verb: 'material.deleted' },
      ]);
      expect(
        await other.query('select count(*)::int n from pm.material_requirements where org_id=$1', [
          other.orgId,
        ]),
      ).toEqual([{ n: 0 }]);
    } finally {
      await Promise.all([org.destroy(), other.destroy()]);
    }
  },
);
