/**
 * The signed-in request context for a Next.js app: the user, their active organization
 * (`session.activeOrganizationId` while they are still a member there, else the first one) and their
 * role in it. Memoized per server render with React `cache`.
 *
 * Each app calls `createRequestContext` once in its `server/session.ts` and re-exports the result.
 * The app keeps its own database access (its `asSystem` scope or plain `db`), its role parser and
 * its error type; this module holds the rules every app shares:
 *
 *  - `getContext()`             context or null (never redirects)
 *  - `requirePageContext(path)` redirects to /login?next=... when signed out, /no-workspace when org-less
 *  - `requireActionContext()`   throws the app's "session ended" error (server actions)
 *  - `getApiContext(request)`   like getContext, from the request's own headers (route handlers)
 *  - `tokenContext(user, org)`  the owner of a platform API token, in the token's own org only
 *
 * Next.js only: import it from `@kitstak/auth/request-context`, never from the package root.
 */
import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

/** What the context needs from a Better Auth session. */
export interface RequestSession {
  readonly user: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly image?: string | null;
  };
  readonly session: { readonly activeOrganizationId?: string | null };
}

/** One `core.member` row joined to its organization. */
export interface MembershipRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  /** The raw `core.member.role` string (a comma list, or `deactivated:...`). */
  readonly role: string;
}

export interface OrgSummary<Role extends string> {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  readonly role: Role;
  /** The raw `core.member.role` string (a comma list), as billing reads it. */
  readonly roleString: string;
}

export interface ContextUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly image: string | null;
}

export interface RequestContext<Role extends string, Session extends RequestSession> {
  /** Null for a platform API token (`tokenContext`): there is no browser session. */
  readonly session: Session | null;
  readonly user: ContextUser;
  readonly org: OrgSummary<Role>;
  readonly orgRole: Role;
  /** Every org the user is an active member of (org switcher). */
  readonly orgs: readonly OrgSummary<Role>[];
}

export interface RequestContextOptions<Role extends string, Session extends RequestSession> {
  /** The app's Better Auth `auth.api.getSession`. */
  readonly getSession: (requestHeaders: Headers) => Promise<Session | null>;
  /** Every membership of a person, alphabetical by org name. Runs before any org is known. */
  readonly listMemberships: (userId: string) => Promise<readonly MembershipRow[]>;
  /** The person a platform API token belongs to. */
  readonly findUser: (userId: string) => Promise<ContextUser | null>;
  /** The app's role from a raw member role; null for a deactivated or unknown role. */
  readonly parseOrgRole: (raw: string) => Role | null;
  /** The error a server action throws when there is no context. */
  readonly sessionEnded: () => Error;
  /** Only an API refusal with a matching, verified membership can be attributed. */
  readonly auditDenied?: (ctx: { user: { id: string }; org: { id: string } }) => Promise<void>;
}

export interface RequestContextApi<Role extends string, Session extends RequestSession> {
  readonly getSessionFromHeaders: (requestHeaders: Headers) => Promise<Session | null>;
  readonly getSession: () => Promise<Session | null>;
  readonly listUserOrgs: (userId: string) => Promise<OrgSummary<Role>[]>;
  readonly tokenContext: (userId: string, orgId: string) => Promise<RequestContext<Role, Session> | null>;
  readonly getContext: () => Promise<RequestContext<Role, Session> | null>;
  readonly getApiContext: (
    request: Request,
    denied?: () => Error,
  ) => Promise<RequestContext<Role, Session> | null>;
  readonly requirePageContext: (returnTo?: string) => Promise<RequestContext<Role, Session>>;
  readonly requireActionContext: () => Promise<RequestContext<Role, Session>>;
}

/** Active memberships only: a deactivated or unknown role is left out. */
export function activeOrgs<Role extends string>(
  rows: readonly MembershipRow[],
  parseOrgRole: (raw: string) => Role | null,
): OrgSummary<Role>[] {
  const out: OrgSummary<Role>[] = [];
  for (const row of rows) {
    const role = parseOrgRole(row.role);
    if (role)
      out.push({ id: row.id, name: row.name, slug: row.slug, logo: row.logo, role, roleString: row.role });
  }
  return out;
}

/** The active org: the session's while the person is still a member there, else the first. */
export function pickActiveOrg<Role extends string>(
  orgs: readonly OrgSummary<Role>[],
  activeOrganizationId: string | null | undefined,
): OrgSummary<Role> | null {
  return orgs.find((candidate) => candidate.id === activeOrganizationId) ?? orgs[0] ?? null;
}

/** The page sign-in path, keeping where the person was going. */
export function loginPath(returnTo?: string): string {
  return returnTo ? `/login?next=${encodeURIComponent(returnTo)}` : '/login';
}

export function createRequestContext<Role extends string, Session extends RequestSession>(
  options: RequestContextOptions<Role, Session>,
): RequestContextApi<Role, Session> {
  type Context = RequestContext<Role, Session>;

  const getSessionFromHeaders = (requestHeaders: Headers) => options.getSession(requestHeaders);

  const getSession = cache(async (): Promise<Session | null> => getSessionFromHeaders(await headers()));

  const listUserOrgs = async (userId: string) =>
    activeOrgs(await options.listMemberships(userId), options.parseOrgRole);

  async function buildContext(session: Session | null, denied?: () => Error): Promise<Context | null> {
    if (!session) return null;
    const memberships = await options.listMemberships(session.user.id);
    const orgs = activeOrgs(memberships, options.parseOrgRole);
    const org = pickActiveOrg(orgs, session.session.activeOrganizationId);
    if (!org && denied) {
      // The person may have a seat in another application only. Never guess the workspace.
      const membership = memberships.find((row) => row.id === session.session.activeOrganizationId);
      if (membership)
        await options.auditDenied?.({ user: { id: session.user.id }, org: { id: membership.id } });
      throw denied();
    }
    if (!org) return null;
    return {
      session,
      user: {
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
        image: session.user.image ?? null,
      },
      org,
      orgRole: org.role,
      orgs,
    };
  }

  async function tokenContext(userId: string, orgId: string): Promise<Context | null> {
    const owner = await options.findUser(userId);
    const org = (await listUserOrgs(userId)).find((candidate) => candidate.id === orgId);
    if (!owner || !org) return null;
    return { session: null, user: owner, org, orgRole: org.role, orgs: [org] };
  }

  const getContext = cache(async (): Promise<Context | null> => buildContext(await getSession()));

  async function getApiContext(request: Request, denied?: () => Error): Promise<Context | null> {
    const session = await getSessionFromHeaders(request.headers);
    if (!session) return null;
    return buildContext(session, denied);
  }

  async function requirePageContext(returnTo?: string): Promise<Context> {
    const session = await getSession();
    if (!session) redirect(loginPath(returnTo));
    const context = await getContext();
    if (!context) redirect('/no-workspace');
    return context;
  }

  async function requireActionContext(): Promise<Context> {
    const context = await getContext();
    if (!context) throw options.sessionEnded();
    return context;
  }

  return {
    getSessionFromHeaders,
    getSession,
    listUserOrgs,
    tokenContext,
    getContext,
    getApiContext,
    requirePageContext,
    requireActionContext,
  };
}
