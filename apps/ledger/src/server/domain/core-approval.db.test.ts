import { expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { requireRight } from './access';
import { setCanApproveBills } from './bill-settings';

const ready = await databaseReady();
if (!ready && process.env.REQUIRE_DB === '1') throw new Error('Ledger approval test requires Postgres');

it.skipIf(!ready)(
  'grants and revokes bookkeeper approval immediately and mirrors Core under the Ledger guard',
  async () => {
    const org = await createTestOrg('approval');
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'ledger');
      vi.stubEnv('LEDGER_DB_GUARD', '1');
      const owner = { ...(await org.member('owner')), signedInAt: new Date() };
      const keeper = await org.member('member');
      const ids = [org.orgId, keeper.userId];
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template) values ($1,$2,'ledger','ledger.bookkeeper'), ($1,$3,'ledger','ledger.owner') on conflict do nothing",
        [...ids, owner.userId],
      );
      const check = async (on: boolean) => {
        expect(
          await org.query(
            `select can_approve_bills, exists(select from core.member_roles
           where org_id=$1 and user_id=$2 and app='ledger' and template='ledger.approves_bills') as granted
         from ledger.member_roles where org_id=$1 and user_id=$2 and role='bookkeeper'`,
            ids,
          ),
        ).toEqual([{ can_approve_bills: on, granted: on }]);
        const access = requireRight(keeper, 'bill:approve');
        if (on) await expect(access).resolves.toMatchObject({ role: 'bookkeeper' });
        else await expect(access).rejects.toMatchObject({ code: 'FORBIDDEN' });
      };
      await setCanApproveBills(owner, keeper.userId, true);
      await check(true);
      await expect(
        setCanApproveBills({ ...owner, signedInAt: null }, keeper.userId, false),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await check(true);
      await setCanApproveBills(owner, keeper.userId, false);
      await check(false);
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='ledger'", ids);
      await expect(setCanApproveBills(owner, keeper.userId, true)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await check(false);
      await expect(requireRight(keeper, 'bill:enter')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
  90000,
);
