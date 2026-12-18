import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listAudit, writeAudit, isAuditCursor } from './audit';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.audit_events']);
describe.skipIf(!ready)('T-12 immutable audit history', () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg('audit');
  });
  afterAll(async () => {
    await org?.destroy();
  });

  it('drops a competing denial without waiting for the first transaction to finish', async () => {
    const actor = await org.addUser('member');
    const denial = {
      text: `INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
        VALUES ($1,$2,'wms','auth.forbidden','organization',$1) RETURNING id`,
      values: [org.orgId, actor],
    };
    await org.tx(async (first) => {
      expect((await first.query(denial)).rows).toHaveLength(1);
      // Keep the first insert uncommitted. A blocking lock will time out
      // instead of completing this second insert with no rows.
      await org.tx(async (second) => {
        await second.query("SET LOCAL lock_timeout='500ms'");
        expect((await second.query(denial)).rows).toHaveLength(0);
      });
    });
    expect((await org.pool.query(denial)).rows).toHaveLength(1);
  });

  it('bounds concurrent denials independently per actor, workspace and source', async () => {
    const actorId = await org.addUser('member');
    const { db, orgId } = org;
    const input = {
      orgId,
      entityId: orgId,
      entityType: 'organization',
      actorId,
      source: 'ledger',
      action: 'auth.forbidden',
    } as const;
    await Promise.all(Array.from({ length: 24 }, () => writeAudit(db, input)));
    const burst = await listAudit(db, { orgId, actorId, source: 'ledger', action: input.action });
    expect(burst.events.length).toBeGreaterThan(0);
    expect(burst.events.length).toBeLessThanOrEqual(6);
    // Contention can reduce the sample. Sequential retries may fill it but cannot exceed it.
    for (let i = 0; i < 7; i++) await writeAudit(db, input);
    await writeAudit(db, { ...input, source: 'crew' });
    await writeAudit(db, { ...input, actorId: org.userId });
    const other = await createTestOrg('other-denials');
    try {
      await org.query(
        "INSERT INTO core.member(user_id,organization_id,role,created_at) VALUES ($1,$2,'member',now())",
        [actorId, other.orgId],
      );
      await writeAudit(db, { ...input, orgId: other.orgId, entityId: other.orgId });
      const log = async (workspace: string, actor: string, source: 'ledger' | 'crew') =>
        (await listAudit(db, { orgId: workspace, actorId: actor, source, action: input.action })).events;
      expect(await log(orgId, actorId, 'ledger')).toHaveLength(6);
      expect(await log(orgId, actorId, 'crew')).toHaveLength(1);
      expect(await log(orgId, org.userId, 'ledger')).toHaveLength(1);
      expect(await log(other.orgId, actorId, 'ledger')).toHaveLength(1);
    } finally {
      await other.destroy();
    }
  });

  it('attributes organization and membership changes, excludes values and rolls back with the write', async () => {
    const { orgId, userId, db } = org;
    const member = await org.addUser('member');
    await org.tx(async (client) => {
      await client.query("select set_config('core.actor_id',$1,true)", [userId]);
      await client.query('update core.organization set name=$1,metadata=$1 where id=$2', [
        'private-text',
        orgId,
      ]);
      await client.query("update core.member set role='admin' where organization_id=$1 and user_id=$2", [
        orgId,
        member,
      ]);
      await client.query('delete from core.member where organization_id=$1 and user_id=$2', [orgId, member]);
    });
    const history = await listAudit(db, { orgId, actorId: userId, source: 'core' });
    expect(history.events.map((e) => e.action)).toEqual([
      'member.delete',
      'member.update',
      'organization.update',
    ]);
    expect(history.events[1]?.changes).toEqual(['role']);
    expect(history.events[2]).toMatchObject({
      entityId: orgId,
      entityType: 'organization',
      changes: ['name', 'metadata'],
    });
    expect(JSON.stringify(history)).not.toContain('private-text');
    await expect(
      org.tx(async (client) => {
        await client.query("update core.organization set name='rolled back' where id=$1", [orgId]);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect((await listAudit(db, { orgId, action: 'organization.update' })).events).toHaveLength(1);
  });

  it('captures the actor, subject and lifecycle of an H grant without role labels or scope values', async () => {
    const { orgId, userId, db } = org;
    const role = randomUUID();
    const assignment = randomUUID();
    await org.tx(async (client) => {
      await client.query("select set_config('kitstak.role_actor',$1,true)", [userId]);
      await client.query("insert into core.roles(id,org_id,app,label) values($1,$2,'core','private-role')", [
        role,
        orgId,
      ]);
      await client.query(
        "insert into core.role_permissions(role_id,permission,effect) values($1,'core.roles.update','grant')",
        [role],
      );
      await client.query(
        "insert into core.member_roles(id,org_id,user_id,app,role_id) values($1,$2,$3,'core',$4)",
        [assignment, orgId, userId, role],
      );
      await client.query('update core.member_roles set scopes=$1 where id=$2', [
        { site: ['private-site'] },
        assignment,
      ]);
      await client.query('delete from core.member_roles where id=$1', [assignment]);
      await client.query('delete from core.role_permissions where role_id=$1', [role]);
      await client.query('delete from core.roles where id=$1', [role]);
    });
    const grants = await listAudit(db, { orgId, actorId: userId, entityId: role });
    expect(grants.events.map((e) => e.action)).toEqual([
      'roles.delete',
      'role_permissions.delete',
      'role_permissions.insert',
      'roles.insert',
    ]);
    expect(grants.events[2]?.changes).toContain('permission');
    const memberships = await listAudit(db, { orgId, actorId: userId, entityId: assignment });
    expect(memberships.events.map((e) => e.action)).toEqual([
      'member_roles.delete',
      'member_roles.update',
      'member_roles.insert',
    ]);
    expect(memberships.events[1]?.changes).toEqual(['scopes']);
    expect(JSON.stringify([grants, memberships])).not.toContain('private-');
  });

  it('paginates identical timestamps without duplicates; a different tenant or filter cannot supply a cursor', async () => {
    const { orgId, userId, db } = org;
    const query = {
      orgId,
      actorId: userId,
      source: 'portal',
      action: 'auth.forbidden',
      entityType: 'organization',
      entityId: orgId,
    } as const;
    await writeAudit(db, query);
    await org.query(
      `insert into core.audit_events(org_id,actor_id,source,action,entity_type,entity_id,occurred_at)
    select $1::uuid,$2,'portal','auth.forbidden','organization',$1::uuid,now() from generate_series(1,3)`,
      [orgId, userId],
    );
    const first = await listAudit(db, { ...query, limit: 2 });
    expect(isAuditCursor(first.nextCursor!)).toBe(true);
    const before = first.nextCursor!;
    const last = await listAudit(db, { ...query, before, limit: 2 });
    expect(last.nextCursor).toBeNull();
    expect(new Set([...first.events, ...last.events].map((e) => e.id)).size).toBe(4);
    expect(last.events.every((e) => e.orgId === orgId && e.at.endsWith('Z'))).toBe(true);
    for (const scope of [{ orgId: randomUUID() }, { orgId, source: 'core' as const }]) {
      expect((await listAudit(db, { ...scope, before })).events).toEqual([]);
    }
    expect((await listAudit(db, { orgId, action: "' OR true --" })).events).toEqual([]);
    await expect(listAudit(db, { orgId, limit: 101 })).rejects.toThrow('Invalid audit query');
    await expect(listAudit(db, { orgId, before: 'invalid' })).rejects.toThrow('Invalid audit query');
  });

  it('rejects free-form material at both boundaries and disallows owner mutation', async () => {
    const { db, orgId, userId } = org;
    const event = {
      orgId,
      actorId: userId,
      entityType: 'organization',
      entityId: orgId,
      source: 'portal',
      action: 'auth.forbidden',
    } as const;
    for (const change of [
      { action: 'fake-secret' },
      { entityType: 'fake-secret' },
      { changes: ['fake-secret'] },
      { entityId: randomUUID() },
    ]) {
      await expect(writeAudit(db, { ...event, ...change })).rejects.toThrow('Invalid audit event');
    }
    await expect(
      org.query(
        `insert into core.audit_events(org_id,actor_id,source,action,entity_type,entity_id,changes)
    values ($1,$2,'portal','auth.forbidden','organization',$1,ARRAY['fake-secret'])`,
        [orgId, userId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      org.query('update core.audit_events set actor_id=null where org_id=$1', [orgId]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(org.query('delete from core.audit_events where org_id=$1', [orgId])).rejects.toMatchObject({
      code: '42501',
    });
  });
});
