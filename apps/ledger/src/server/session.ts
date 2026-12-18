/**
 * Request context for pages, server actions and route handlers: the signed-in user, their
 * active organization and their org role. The rules are shared by every app
 * (`@kitstak/auth/request-context`); this file supplies Ledger's database access, role parser
 * and error.
 *
 *  - `getContext()`             LedgerContext | null (never redirects)
 *  - `requirePageContext(path)` redirects to /login?next=... when signed out, /no-workspace when org-less
 *  - `requireActionContext()`   throws DomainError('UNAUTHENTICATED') (server actions)
 *  - `getApiContext(request)`   same as getContext but from explicit headers (route handlers)
 *  - `tokenContext(user, org)`  the owner of a platform API token, in the token's own org only
 */
import { auditForbidden } from '@kitstak/db/forbidden';
import 'server-only';
import {
  createRequestContext,
  type ContextUser as SharedContextUser,
  type OrgSummary as SharedOrgSummary,
  type RequestContext,
} from '@kitstak/auth/request-context';
import { asc, eq } from 'drizzle-orm';
import { member, organization, user } from '@kitstak/db/schema';
import { auth, type AuthSession } from '@/server/auth';
import { db } from '@/server/db';
import { runAsActor } from '@kitstak/db/request-pool';
import { asSystem } from '@/server/db/scope';
import { DomainError } from '@/server/errors';
import { parseOrgRole, type OrgRole } from '@/lib/permissions';

export type Session = AuthSession;
export type OrgSummary = SharedOrgSummary<OrgRole>;
export type ContextUser = SharedContextUser;
export type LedgerContext = RequestContext<OrgRole, Session>;

export const {
  getSessionFromHeaders,
  getSession,
  listUserOrgs,
  tokenContext,
  getContext,
  getApiContext,
  requirePageContext,
  requireActionContext,
} = createRequestContext<OrgRole, Session>({
  auditDenied,
  getSession: (requestHeaders) => auth.api.getSession({ headers: requestHeaders }),
  // Runs before any workspace is known: it is how the workspace is found.
  listMemberships: (userId) =>
    runAsActor(userId, async () =>
      asSystem('sign in: list the workspaces of a person', () =>
        db
          .select({
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            logo: organization.logo,
            role: member.role,
          })
          .from(member)
          .innerJoin(organization, eq(member.organizationId, organization.id))
          .where(eq(member.userId, userId))
          .orderBy(asc(organization.name)),
      ),
    ),
  findUser: async (userId) => {
    const [owner] = await asSystem('token sign in: the person a platform API token belongs to', () =>
      db
        .select({ id: user.id, name: user.name, email: user.email, image: user.image })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1),
    );
    return owner ?? null;
  },
  parseOrgRole,
  sessionEnded: () =>
    new DomainError('UNAUTHENTICATED', 'Your session ended. Sign in again to keep working.'),
});

export function auditDenied(ctx: { user: { id: string }; org: { id: string } }) {
  return auditForbidden('ledger', ctx.user.id, ctx.org.id, (work) =>
    asSystem('audit: record a verified permission refusal', () => work(db)),
  );
}
