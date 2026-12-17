import { sql } from 'drizzle-orm';
import { queryRows, type Executor } from './programs/executor';
import { restrictedLogin, runAsActor } from './request-pool';

interface InvitationRow {
  id: string;
  org_name: string;
  inviter_name: string | null;
}

/** For a verified server session before an organization is known. Only Portal accepts invitations. */
export async function pendingInvitations(
  db: Pick<Executor, 'execute'>,
  databaseUrl: string,
  session: { user: { id: string; emailVerified: boolean }; session: { token: string } },
) {
  const {
    user,
    session: { token },
  } = session;
  if (!user.emailVerified || !token) return [];
  try {
    // Local development databases may predate the restricted roles. Check the same live
    // session and current email there, and never retry a failed restricted read as owner.
    const statement = restrictedLogin(databaseUrl)
      ? sql`select id, org_name, inviter_name from core.pending_invitations(${token}::text)`
      : sql`select i.id, o.name as org_name, inviter.name as inviter_name
              from core.session s
              join core."user" u on u.id = s.user_id
              join core.invitation i on lower(i.email) = lower(u.email)
              join core.organization o on o.id = i.organization_id
              left join core."user" inviter on inviter.id = i.inviter_id
             where s.token = ${token} and s.user_id = ${user.id}::uuid and s.expires_at > now()
               and u.email_verified and i.status = 'pending' and i.expires_at > now()
               and not exists (select from core.sign_in_blocks b where b.user_id = s.user_id)
             order by i.expires_at desc, i.id limit 5`;
    const rows = await runAsActor(user.id, () => queryRows<InvitationRow>(db, statement));
    return rows.map((row) => ({ id: row.id, orgName: row.org_name, inviterName: row.inviter_name }));
  } catch {
    // The optional invitation list must never surface database errors containing session parameters.
    return [];
  }
}
