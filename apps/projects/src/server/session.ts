import { auditForbidden } from '@kitstak/db/forbidden';
import { runAsActor } from '@kitstak/db/request-actor';
/**
 * Request context for pages, server actions and route handlers: the signed-in user, their
 * active organization and their org role. The rules are shared by every app
 * (`@kitstak/auth/request-context`); this file supplies Projects's database access, role parser
 * and error.
 *
 *  - `getContext()`             ProjectsContext | null (never redirects)
 *  - `requirePageContext(path)` redirects to /login?next=... when signed out, /no-workspace when org-less
 *  - `requireActionContext()`   throws DomainError('UNAUTHENTICATED') (server actions)
 *  - `getApiContext(request)`   same as getContext but from explicit headers (route handlers)
 *  - `tokenContext(user, org)`  the owner of a platform API token, in the token's own org only
 */
import { selectOrg } from '@/server/request-org';
import 'server-only';
import { projectOrgRole } from '@kitstak/pm-bridge/permissions';
import {
  coreAccess,
  resolveAppAssignments,
  usesCoreRoles,
  type RoleAssignment,
} from '@kitstak/db/member-roles';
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
import { redirect } from 'next/navigation';
import { admittedToProjects } from './domain/authz';
import { forbidden, DomainError } from '@/server/errors';
import { parseOrgRole, type OrgRole } from '@/lib/permissions';

export type Session = AuthSession;
export type OrgSummary = SharedOrgSummary<OrgRole>;
export type ContextUser = SharedContextUser;
export type ProjectsContext = RequestContext<OrgRole, Session> & {
  readonly assignments?: readonly RoleAssignment[];
  readonly coreAssignments?: readonly RoleAssignment[];
};

const context = createRequestContext<OrgRole, Session>({
  auditDenied,
  getSession: (requestHeaders) => auth.api.getSession({ headers: requestHeaders }),
  listMemberships: (userId) =>
    runAsActor(
      userId,
      async () =>
        await db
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
  findUser: async (userId) => {
    const [owner] = await db
      .select({ id: user.id, name: user.name, email: user.email, image: user.image })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    return owner ?? null;
  },
  parseOrgRole,
  sessionEnded: () =>
    new DomainError('UNAUTHENTICATED', 'Your session ended. Sign in again to keep working.'),
});

export const { getSessionFromHeaders, getSession, listUserOrgs } = context;

async function withRoles(ctx: ProjectsContext): Promise<ProjectsContext | null> {
  selectOrg(ctx.org.id);
  const { assignments: coreAssignments } = await coreAccess(db, ctx.org.id, ctx.user.id, [ctx.orgRole]);
  ctx = { ...ctx, coreAssignments };
  if (!usesCoreRoles('projects')) return ctx;
  const assignments = await resolveAppAssignments(
    db,
    { app: 'projects', orgId: ctx.org.id, userId: ctx.user.id },
    [],
  );
  if (!admittedToProjects(assignments)) return null;
  const orgRole = projectOrgRole(assignments, ctx.orgRole);
  return { ...ctx, orgRole, assignments };
}

async function optional(ctx: ProjectsContext | null) {
  return ctx ? withRoles(ctx) : null;
}
export const tokenContext = async (...args: Parameters<typeof context.tokenContext>) =>
  optional(await context.tokenContext(...args));
export const getContext = async () => optional(await context.getContext());
async function requireRoles(ctx: ProjectsContext) {
  const reader = await withRoles(ctx);
  if (!reader) {
    await auditDenied(ctx);
    throw forbidden();
  }
  return reader;
}
export const getApiContext = async (...args: Parameters<typeof context.getApiContext>) => {
  const ctx = await context.getApiContext(...args);
  return ctx ? requireRoles(ctx) : null;
};
export const requirePageContext = async (...args: Parameters<typeof context.requirePageContext>) =>
  (await withRoles(await context.requirePageContext(...args))) ?? redirect('/no-workspace');
export const requireActionContext = async () => requireRoles(await context.requireActionContext());

export function auditDenied(ctx: { user: { id: string }; org: { id: string } }) {
  return auditForbidden('projects', ctx.user.id, ctx.org.id, (work) => work(db));
}
