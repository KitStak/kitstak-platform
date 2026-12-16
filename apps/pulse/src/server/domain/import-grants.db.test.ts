import { expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import {
  createImportBatch,
  checkImportBatch,
  importBatchExists,
  appendImportRows,
  importErrorReport,
  listImportRows,
  getImportBatch,
  getImportProgress,
  listImportBatches,
  listImportStreams,
} from './imports';

it.skipIf(!(await databaseReady()))(
  'honors explicit Pulse import grants, stream restrictions and revocation without a template role',
  async () => {
    const org = await createTestOrg('pulse-import-grants');
    try {
      const actor = await org.member('member');
      const [role] = await org.query<{ id: string }>(
        "insert into core.roles(org_id,app,label) values ($1,'pulse','Importer') returning id",
        [org.orgId],
      );
      const grant = (key: string) =>
        org.query('insert into core.role_permissions(role_id,permission) values($1,$2)', [role!.id, key]);
      await grant('pulse.workspace.read');
      await grant('pulse.imports.run_floor');
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values($1,$2,'pulse',$3,'{}')",
        [org.orgId, actor.userId, role!.id],
      );
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'pulse');
      const start = (stream: string) => createImportBatch(actor, { stream, headers: ['name'] });
      const floor = (await start('production')).batch;
      expect((await getImportBatch(actor, floor.id)).id).toBe(floor.id);
      await expect(start('costs')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await grant('pulse.imports.run');
      const costs = (await start('costs')).batch;
      await expect(start('labor_rates')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await grant('pulse.rates.manage');
      const rates = (await start('labor_rates')).batch;
      expect((await getImportBatch(actor, rates.id)).id).toBe(rates.id);
      await org.query(
        "delete from core.role_permissions where role_id=$1 and permission='pulse.rates.manage'",
        [role!.id],
      );
      expect(await importBatchExists(actor, rates.id)).toBe(false);
      await expect(getImportBatch(actor, rates.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await listImportBatches(actor)).map((b) => b.id)).not.toContain(rates.id);
      await org.query(
        "delete from core.role_permissions where role_id=$1 and permission='pulse.imports.run'",
        [role!.id],
      );
      expect((await listImportBatches(actor, { limit: 1 })).map((b) => b.id)).toEqual([floor.id]);
      expect((await listImportStreams(actor)).map((s) => s.stream).sort()).toEqual([
        'indirect_time',
        'materials',
        'production',
        'time_punches',
      ]);
      await expect(getImportProgress(actor, costs.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await org.query(
        "delete from core.role_permissions where role_id=$1 and permission='pulse.imports.run_floor'",
        [role!.id],
      );
      await expect(getImportBatch(actor, floor.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(listImportBatches(actor)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);

it.skipIf(!(await databaseReady()))(
  'rechecks wage and money visibility for stored preview cells, changes and CSV diagnostics',
  async () => {
    const org = await createTestOrg('pulse-import-fields');
    try {
      const actor = await org.member('owner');
      const [role] = await org.query<{ id: string }>(
        "insert into core.roles(org_id,app,label) values ($1,'pulse','Restrictions') returning id",
        [org.orgId],
      );
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'pulse','pulse.owner','{}')",
        [org.orgId, actor.userId],
      );
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values($1,$2,'pulse',$3,'{}')",
        [org.orgId, actor.userId, role!.id],
      );
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'pulse');
      const { batch } = await createImportBatch(actor, {
        stream: 'labor_rates',
        headers: ['labor_class_code', 'wage_per_hour', 'wage'],
      });
      await appendImportRows(actor, batch.id, [{ n: 2, cells: ['PACK', '9876.54', '4567.89'] }], {
        done: true,
      });
      const column = 'wage_per_hour';
      await org.query(
        "update pulse.import_rows set action='error', messages=$2::jsonb, parsed=$3::jsonb where batch_id=$1",
        [
          batch.id,
          JSON.stringify([{ column, level: 'error', text: 'Invalid 9876.54' }]),
          JSON.stringify({ changes: [{ column, from: '123.45', to: '9876.54' }] }),
        ],
      );
      expect((await listImportRows(actor, batch.id)).rows[0]?.cells).toEqual(['PACK', '9876.54', '4567.89']);
      expect((await importErrorReport(actor, batch.id)).csv).toContain('9876.54');
      for (const key of ['pulse.wages', 'pulse.money']) {
        await org.query("insert into core.role_permissions(role_id,permission,effect) values($1,$2,'deny')", [
          role!.id,
          key,
        ]);
        await expect(
          checkImportBatch(actor, batch.id, { mapping: ['labor_class_code', 'effective_from'] }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        const preview = await listImportRows(actor, batch.id);
        expect(preview.rows[0]?.cells).toEqual(['PACK', '', '']);
        expect(JSON.stringify(preview)).not.toMatch(/9876|4567|123\.45/);
        const { csv } = await importErrorReport(actor, batch.id);
        expect(csv).toContain('PACK');
        expect(csv).not.toMatch(/9876|4567|123\.45/);
        await org.query('delete from core.role_permissions where role_id=$1', [role!.id]);
      }
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);
