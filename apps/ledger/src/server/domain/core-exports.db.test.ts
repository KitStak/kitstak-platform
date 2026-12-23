import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { getCustomerBalance, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { ensureLedgerSetup } from './setup';
import { exportBookFile, exportEverything } from './doc-exports';
import { ledgerAccessFor } from './access';
const { getApiContext, auditDenied } = vi.hoisted(() => ({ getApiContext: vi.fn(), auditDenied: vi.fn() }));
vi.mock('@/server/session', () => ({ getApiContext, auditDenied }));
vi.mock('@/server/plan-gate', () => ({
  assertPlanAllows: async () => undefined,
  isPlanSafeMethod: (method: string) => method === 'GET',
}));
const ready = await databaseReady();
if (!ready && process.env.REQUIRE_DB === '1') throw new Error('Ledger export test requires Postgres');
it.skipIf(!ready)(
  'separates bridge balances from invoice API, CSV and ZIP access under live grants and field denials',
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
      const { GET: list } = await import('@/app/api/v1/invoices/route');
      const invoices = () =>
        list(new Request('https://ledger.test/api/v1/invoices'), { params: Promise.resolve({}) });
      const [customer] = await org.query<{ id: string }>(
        "insert into core.customers(org_id, code, name) values ($1,'FIELDS','Field Supply') returning id",
        [org.orgId],
      );
      const balance = () =>
        withOrg(org.orgId, () =>
          getCustomerBalance(db as unknown as BridgeExecutor, owner, { coreCustomerId: customer!.id }),
        );
      const csv = () => exportBookFile(owner, 'invoices.csv');
      // The ZIP is a stream: read it to its end, so no read is left running behind the next step.
      const zipFiles = async () => {
        const zip = await exportEverything(owner);
        await new Response(zip.body).arrayBuffer();
        return zip.files;
      };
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
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.exports.run','grant'),($1,'ledger.balances.read','grant')",
        [id],
      );
      // Seeing a customer's balance in CRM does not confer book access or export rights to invoice amounts.
      expect(await balance()).toMatchObject({ available: true, moneyHidden: false, balanceCents: '0' });
      expect((await invoices()).status).toBe(403);
      expect((await request()).status).toBe(403);
      await expect(csv()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await org.query(
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.money.read','grant')",
        [id],
      );
      expect((await invoices()).status).toBe(200);
      const granted = await request();
      expect(granted.status).toBe(200);
      expect(granted.headers.get('content-type')).toContain('text/csv');
      expect((await csv()).fileName).toBe(`ledger-invoices-${owner.orgSlug}.csv`);
      expect(await zipFiles()).toContain('invoices.csv');
      await org.query(
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.balances','deny')",
        [id],
      );
      expect((await ledgerAccessFor(owner)).seesBalances).toBe(false);
      expect(await balance()).toMatchObject({
        available: true,
        moneyHidden: true,
        balanceCents: null,
        pastDueCents: null,
        inDisputeCents: null,
      });
      expect((await invoices()).status).toBe(200);
      expect((await request()).status).toBe(200);
      await org.query(
        "insert into core.role_permissions(role_id,permission,effect) values ($1,'ledger.money','deny')",
        [id],
      );
      expect((await invoices()).status).toBe(403);
      expect((await request()).status).toBe(403);
      await expect(csv()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await zipFiles()).not.toContain('invoices.csv');
      await org.query("delete from core.member_roles where org_id=$1 and app='ledger'", [org.orgId]);
      expect((await request()).status).toBe(403);
      expect(auditDenied).toHaveBeenCalledTimes(5);
      for (const [context] of auditDenied.mock.calls)
        expect(context).toMatchObject({ user: { id: owner.userId }, org: { id: org.orgId } });
      await expect(exportEverything(owner)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
  90000,
);
