import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { ensureLedgerSetup } from './setup';
import { exportBookFile, exportEverything } from './doc-exports';
import { ledgerAccessFor } from './access';
const { getApiContext } = vi.hoisted(() => ({ getApiContext: vi.fn() }));
vi.mock('@/server/session', () => ({ getApiContext }));
vi.mock('@/server/plan-gate', () => ({ assertPlanAllows: async () => undefined }));
const ready = await databaseReady();
if (!ready && process.env.REQUIRE_DB === '1') throw new Error('Ledger export test requires Postgres');
it.skipIf(!ready)(
  'requires both export and live money rights and respects field denial on CSV and ZIP',
  async () => {
    const org = await createTestOrg('fields');
    try {
      const owner = await org.member('owner');
      await ensureLedgerSetup(org.orgId);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'ledger');
      const { GET } = await import('@/app/api/v1/export/[file]/route');
      getApiContext.mockResolvedValue({
        user: { id: owner.userId, name: owner.userName },
        org: { id: org.orgId, slug: org.slug },
        orgRole: 'owner',
      });
      const request = () =>
        GET(new Request('https://ledger.test/api/v1/export/invoices.csv'), {
          params: Promise.resolve({ file: 'invoices.csv' }),
        });
      const csv = () => exportBookFile(owner, 'invoices.csv');
      const [role] = await org.query<{ id: string }>(
        "insert into core.roles(org_id,app,label) values($1,'ledger','Book export') returning id",
        [org.orgId],
      );
      const id = role!.id;
      await org.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'ledger',$3)", [
        org.orgId,
        owner.userId,
        id,
      ]);
      await org.query(
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.exports.run','grant')",
        [id],
      );
      expect((await request()).status).toBe(403);
      await expect(csv()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await org.query(
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.money.read','grant')",
        [id],
      );
      const granted = await request();
      expect(granted.status).toBe(200);
      expect(granted.headers.get('content-type')).toContain('text/csv');
      expect((await csv()).fileName).toBe(`ledger-invoices-${owner.orgSlug}.csv`);
      expect((await exportEverything(owner)).files).toContain('invoices.csv');
      await org.query(
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.money','deny'),($1,'ledger.balances','deny')",
        [id],
      );
      expect((await ledgerAccessFor(owner)).seesBalances).toBe(false);
      expect((await request()).status).toBe(403);
      await expect(csv()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await exportEverything(owner)).files).not.toContain('invoices.csv');
      await org.query("delete from core.member_roles where org_id=$1 and app='ledger'", [org.orgId]);
      expect((await request()).status).toBe(403);
      await expect(exportEverything(owner)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
  90000,
);
