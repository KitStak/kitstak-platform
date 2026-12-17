import { expect, it } from 'vitest';
import { pendingInvitations } from './pending-invitations';
import { createTestOrg, databaseReady, TEST_DATABASE_URL } from './programs/test-support';

it.skipIf(!(await databaseReady(['core.session', 'core.invitation', 'core.sign_in_blocks'])))(
  'joins invitations to the current verified account in a development database',
  async () => {
    const org = await createTestOrg('pending');
    const token = crypto.randomUUID();
    const id = crypto.randomUUID();
    try {
      await org.query(
        `insert into core.session(id,user_id,token,expires_at,created_at,updated_at)
        values ($1,$2,$3,now()+interval '1 day',now(),now())`,
        [crypto.randomUUID(), org.userId, token],
      );
      await org.query(
        `insert into core.invitation(id,organization_id,email,status,expires_at,inviter_id,created_at)
        values ($1,$2,$3,'pending',now()+interval '1 day',$4,now())`,
        [id, org.orgId, `${org.userId}@DB-TEST.EXAMPLE`, org.userId],
      );
      const read = (value: string) =>
        pendingInvitations(org.db, TEST_DATABASE_URL, {
          user: { id: org.userId, emailVerified: true },
          session: { token: value },
        });
      expect(await read(token)).toMatchObject([{ id, inviterName: 'Test owner' }]);
      expect(await read('wrong-token')).toEqual([]);
      await org.query('update core."user" set email_verified=false where id=$1', [org.userId]);
      expect(await read(token)).toEqual([]);
    } finally {
      await org.destroy();
    }
  },
);
