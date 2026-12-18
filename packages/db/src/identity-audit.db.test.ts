import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiToken, recordApiTokenEvent, resolveApiToken, revokeApiToken } from './api-tokens';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.audit_events', 'core.session', 'core.api_tokens']);

describe.skipIf(!ready)('Core identity audit', () => {
  let org: TestOrg;
  let other: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg('identity-audit');
    other = await createTestOrg('identity-other');
  });

  afterAll(async () => {
    await other?.destroy();
    await org?.destroy();
  });

  async function events(id: string) {
    return org.query(
      `SELECT org_id,actor_id,action,entity_type,changes FROM core.audit_events
      WHERE entity_id=$1 AND source='core' ORDER BY occurred_at`,
      [id],
    );
  }

  it('binds sign-in and switching to active membership without duplicating refreshes or exposing credentials', async () => {
    const user = await org.addUser('member');
    const session = randomUUID();
    await org.query('SELECT core.audit_sign_in_failure(NULL::uuid)');
    await org.query('SELECT core.audit_sign_in_failure($1)', [user]);
    await org.query(
      `INSERT INTO core.session(id,user_id,token,created_at,updated_at,expires_at,active_organization_id)
        VALUES ($1,$2,$3,now(),now(),now()+interval '1 day',$4)`,
      [session, user, randomUUID(), org.orgId],
    );
    const switchTo = (id: string | null) =>
      org.query('UPDATE core.session SET active_organization_id=$1 WHERE id=$2', [id, session]);
    await switchTo(org.orgId);
    await switchTo(other.orgId);
    await switchTo(null);
    await switchTo('invalid');
    const member = randomUUID();
    await org.query(
      `INSERT INTO core.member(id,user_id,organization_id,role,created_at) VALUES ($1,$2,$3,'member,deactivated:admin',now())`,
      [member, user, other.orgId],
    );
    await switchTo(other.orgId);
    await switchTo(null);
    await org.query("UPDATE core.member SET role='member' WHERE id=$1", [member]);
    await org.query('SELECT core.audit_sign_in_failure($1)', [user]);
    await switchTo(other.orgId);
    const common = { actor_id: user, entity_type: 'user', changes: [] };
    expect(await events(user)).toEqual([
      { ...common, org_id: org.orgId, actor_id: null, action: 'auth.sign_in_failed' },
      { ...common, org_id: org.orgId, action: 'auth.sign_in' },
      { ...common, org_id: other.orgId, action: 'auth.organization_switched' },
    ]);
  });

  it('coalesces authentication and records each write outcome and actual revoker with no token metadata', async () => {
    const user = await org.addUser('member');
    const made = await createApiToken(org.db, {
      orgId: org.orgId,
      userId: user,
      name: 'Private label',
      scopes: ['crm:write'],
      days: 7,
    });
    const tokenId = made.record.id;
    for (let i = 0; i < 2; i++) await resolveApiToken(org.db, `Bearer ${made.token}`);
    expect((await events(tokenId)).map((e) => e.action)).toEqual([
      'api_token.created',
      'api_token.authenticated',
    ]);
    await resolveApiToken(org.db, `Bearer ${made.token}`, { now: new Date(Date.now() + 61_000) });
    for (const errorCode of [null, 'FORBIDDEN', 'INVALID']) {
      await recordApiTokenEvent(org.db, {
        tokenId,
        orgId: org.orgId,
        app: 'crm',
        action: 'private action',
        target: { name: 'private target' },
        ok: !errorCode,
        errorCode,
      });
    }
    await expect(
      org.query(
        `INSERT INTO core.api_token_events(token_id,org_id,app,action,ok) VALUES ($1,$2,'crm','invalid',true)`,
        [tokenId, other.orgId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    for (let i = 0; i < 2; i++)
      await revokeApiToken(org.db, { tokenId, orgId: org.orgId, actorId: org.userId, actorIsManager: true });
    const common = { org_id: org.orgId, actor_id: user, entity_type: 'api_token', changes: [] };
    expect(await events(tokenId)).toEqual([
      ...['created', 'authenticated', 'authenticated', 'used', 'denied', 'failed'].map((kind) => ({
        ...common,
        action: 'api_token.' + kind,
      })),
      { ...common, actor_id: org.userId, action: 'api_token.revoked' },
    ]);
  });

  it('preserves a system revocation when membership is removed', async () => {
    const user = await org.addUser('member');
    const made = await createApiToken(org.db, {
      orgId: org.orgId,
      userId: user,
      name: 'Revoked',
      scopes: ['crm:read'],
      days: 7,
    });
    await org.query('DELETE FROM core.member WHERE user_id=$1 AND organization_id=$2', [user, org.orgId]);
    expect(await events(made.record.id)).toMatchObject([
      { actor_id: user, action: 'api_token.created' },
      { actor_id: null, action: 'api_token.revoked' },
    ]);
  });
});
