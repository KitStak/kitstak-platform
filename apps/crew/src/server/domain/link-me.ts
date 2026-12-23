/**
 * "Link my login to a person" on `/me` (docs/crew/SPEC.md 6.1). An owner, admin or supervisor whose
 * login has no person record would otherwise be told to ask their supervisor, but they are the
 * supervisor. They may link their own login to a person they manage who has no login yet, or make
 * a person for themselves from their name and email. Plain workers still ask their supervisor.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { user } from '@kitstak/db/schema';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, sites } from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { accessDenied, crewAccessFor, type CrewAccess } from './access';
import { inTx, isUuid, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { createPerson, peopleScope, siteInScope } from './people';

export interface LinkMeOptions {
  readonly canLink: boolean;
  /** The user's own name, split for the "make a person for me" form. */
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string | null;
  /** Active people this reader manages who have no login yet. */
  readonly candidates: readonly { readonly id: string; readonly label: string; readonly number: string }[];
}

async function requireLinker(ctx: DomainContext): Promise<CrewAccess> {
  const access = await crewAccessFor(ctx);
  if (ctx.actorKind !== 'user' || !crewAllows(ctx, access, 'person:manage')) throw accessDenied(access.role);
  if (access.linkedPersonId) throw conflict('Your login is already linked to a person.');
  return access;
}

/** "Maria del Carmen Lopez" as first "Maria del Carmen", last "Lopez". One word goes to the first name. */
export function splitName(name: string | null | undefined): {
  readonly firstName: string;
  readonly lastName: string;
} {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return { firstName: words[0] ?? '', lastName: '' };
  return { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1]! };
}

export const readLinkMeOptions = scoped(async function readLinkMeOptions(
  ctx: DomainContext,
): Promise<LinkMeOptions> {
  const access = await crewAccessFor(ctx);
  const canLink =
    ctx.actorKind === 'user' && crewAllows(ctx, access, 'person:manage') && !access.linkedPersonId;
  if (!canLink || ctx.actorKind !== 'user')
    return { canLink: false, firstName: '', lastName: '', email: null, candidates: [] };
  const [me] = await db
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, ctx.userId));
  const found = await db
    .select({
      id: people.id,
      number: people.number,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      siteCode: sites.code,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        isNull(people.deletedAt),
        isNull(people.userId),
        ne(people.status, 'ended'),
        eq(people.isSample, false),
        peopleScope(access),
      ),
    )
    .orderBy(asc(people.lastName), asc(people.firstName))
    .limit(2000);
  return {
    canLink,
    ...splitName(me?.name),
    email: me?.email ?? null,
    candidates: found.map((row) => ({
      id: row.id,
      number: row.number,
      label: `${row.preferredName?.trim() || row.firstName} ${row.lastName}, ${row.number}, ${row.siteCode}`,
    })),
  };
});

/** Puts the signed in login on a person this reader manages who has no login yet. */
export const linkMeToPerson = scoped(async function linkMeToPerson(
  ctx: DomainContext,
  personId: string,
): Promise<{ readonly personId: string }> {
  const access = await requireLinker(ctx);
  if (!isUuid(personId) || ctx.actorKind !== 'user') throw notFound('That person');
  const userId = ctx.userId;
  return inTx(async (tx) => {
    const [found] = await tx
      .select({ id: people.id, userId: people.userId, homeSiteId: people.homeSiteId, status: people.status })
      .from(people)
      .where(
        and(
          eq(people.orgId, ctx.orgId),
          eq(people.id, personId),
          isNull(people.deletedAt),
          peopleScope(access),
        ),
      );
    if (!found || !siteInScope(access, found.homeSiteId)) throw notFound('That person');
    if (found.status === 'ended') throw invalid('That person has ended. Pick someone who still works here.');
    if (found.userId) throw conflict('That person already has a login. Pick someone else.');
    await tx
      .update(people)
      .set({ userId, updatedAt: new Date(), version: sql`${people.version} + 1` })
      .where(and(eq(people.orgId, ctx.orgId), eq(people.id, personId)));
    await logActivity(tx, ctx, {
      verb: 'person.login_linked',
      entityType: 'person',
      entityId: personId,
      before: { userId: null },
      after: { userId },
      meta: { self: true },
    });
    return { personId };
  });
});

/** Makes a person for the signed in login (an employee at the default site, or the site given). */
export const createMyPerson = scoped(async function createMyPerson(
  ctx: DomainContext,
  input: {
    readonly firstName: string;
    readonly lastName: string;
    readonly email?: string | null;
    readonly homeSiteId?: string | null;
  },
): Promise<{ readonly personId: string }> {
  await requireLinker(ctx);
  if (ctx.actorKind !== 'user') throw notFound('That login');
  const made = await createPerson(ctx, {
    firstName: input.firstName,
    lastName: input.lastName,
    email: input.email ?? null,
    homeSiteId: input.homeSiteId ?? null,
    kind: 'employee',
    status: 'active',
    userId: ctx.userId,
    notifyEmail: false,
  });
  return { personId: made.id };
});
