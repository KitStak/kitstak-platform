import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAssignments, removeRole, replaceAppTemplate } from './member-roles';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.member_roles', 'core.roles', 'core.role_permissions']);
describe.skipIf(!ready)('Core assignments through guarded app editors', () => {
  let org: TestOrg;
  let userId: string;
  beforeAll(async () => {
    org = await createTestOrg('role-adapter');
    userId = await org.addUser('member');
    await org.query("insert into core.role_cutover(org_id,app) values ($1,'core') on conflict do nothing", [
      org.orgId,
    ]);
    for (const app of ['core', 'crew', 'pulse', 'ledger']) {
      await org.query(
        'insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,$3,$4,$5) on conflict do nothing',
        [org.orgId, org.userId, app, app + '.owner', JSON.stringify(app === 'crew' ? { site: 'all' } : {})],
      );
    }
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crew,pulse,ledger');
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });
  for (const app of ['crew', 'pulse', 'ledger'] as const) {
    it(app + ' grants only in the active app and organization and revokes the last permission', async () => {
      const { orgId } = org;
      const actor = { orgId, userId: org.userId, actorKind: 'user', signedInAt: new Date() };
      const target = { orgId, userId, app };
      await org.db.transaction(async (tx) => {
        await tx.execute(sql.raw('set local role ' + app + '_app'));
        await tx.execute(sql`select set_config(${app + '.org_id'},${orgId},true)`);
        await expect(
          replaceAppTemplate(tx, { ...actor, signedInAt: null }, app, userId, 'viewer'),
        ).rejects.toMatchObject({ code: 'REFUSED' });
        await expect(
          replaceAppTemplate(tx, { ...actor, userId }, app, userId, 'owner'),
        ).rejects.toMatchObject({ code: 'REFUSED' });
        await replaceAppTemplate(tx, actor, app, userId, 'viewer');
        expect((await loadAssignments(tx, target)).map((r) => r.role)).toEqual([app + '.viewer']);
        if (app !== 'crew') {
          const role = app === 'ledger' ? 'bookkeeper' : 'viewer';
          const addon = app === 'ledger' ? 'ledger.approves_bills' : 'pulse.sees_money';
          const switches = { canApproveBills: true, seesMoney: true };
          await replaceAppTemplate(tx, actor, app, userId, role, switches);
          expect(
            (await loadAssignments(tx, target)).find((r) => r.role === addon)?.permissions.length,
          ).toBeGreaterThan(0);
          await replaceAppTemplate(tx, actor, app, userId, app === 'ledger' ? 'viewer' : 'none', switches);
          expect((await loadAssignments(tx, target)).map((r) => r.role)).not.toContain(addon);
          await replaceAppTemplate(tx, actor, app, userId, role, switches);
          expect(
            (await loadAssignments(tx, target)).find((r) => r.role === addon)?.permissions.length,
          ).toBeGreaterThan(0);
        }
        await replaceAppTemplate(tx, actor, app, userId, 'none');
        expect(await loadAssignments(tx, target)).toEqual([]);
        await expect(replaceAppTemplate(tx, actor, app, org.userId, 'none')).rejects.toMatchObject({
          code: 'REFUSED',
        });
      });
    });
    if (app !== 'crew') {
      it(app + ' removes a dependent switch atomically on removal of the last qualifying role', async () => {
        const { orgId } = org;
        const person = await org.addUser('member');
        const addon = app === 'pulse' ? 'pulse.sees_money' : 'ledger.approves_bills';
        const base = app === 'pulse' ? 'pulse.viewer' : 'ledger.bookkeeper';
        async function insert(template: string) {
          const [row] = await org.query<{ id: string }>(
            'insert into core.member_roles(org_id,user_id,app,template) values ($1,$2,$3,$4) returning id',
            [orgId, person, app, template],
          );
          return row!.id;
        }
        const target = { orgId, app, userId: person };
        await insert(addon);
        expect((await loadAssignments(org.db, target))[0]?.permissions).toEqual([]);
        const id = await insert(base);
        const assignments = await loadAssignments(org.db, { orgId, userId: org.userId, app });
        const grantor = {
          principal: { kind: 'session', orgId, userId: org.userId, assignments },
          appOwner: true,
          orgOwnerOrAdmin: true,
          freshSession: true,
        } as const;
        if (app === 'pulse') {
          const second = await insert('pulse.manager');
          await removeRole(org.db, { orgId, id: second, grantor });
          expect(
            (await loadAssignments(org.db, target)).find((a) => a.role === addon)?.permissions.length,
          ).toBeGreaterThan(0);
        }
        await removeRole(org.db, { orgId, id, grantor });
        expect(await loadAssignments(org.db, target)).toEqual([]);
      });
    }
  }
});
