/** Per-user preferences, favorites (stars) and recents. */
import 'server-only';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import {
  favorites,
  dashboards,
  goals,
  spaces,
  savedViews,
  projects,
  recents,
  userPrefs,
  type FavoriteEntityType,
  type RecentEntityType,
} from '@/server/db/schema';
import type { NotificationKind } from '@/lib/constants';
import { rankAfter } from '@/lib/rank';
import { visibleProjectIds, visibleTaskIds } from './access';
import { visibleGoalsWhere } from './goals';
import { visibleDashboards } from './views';
import { visibleSpaces } from './spaces';
import type { DomainContext } from './_shared';

export interface UserPrefs {
  /** Per-kind inbox toggles; missing = on. */
  readonly notifications?: Partial<Record<NotificationKind, boolean>>;
  /**
   * How often new notifications are emailed (server/domain/notification-emails.ts). Missing means
   * 'instant': one grouped email every few minutes while there is something new.
   */
  readonly emailDigest?: 'instant' | 'daily' | 'weekly' | 'off';
  readonly onboarding?: {
    readonly completedSteps?: readonly string[];
    readonly dismissed?: boolean;
    readonly tourSeen?: boolean;
    /** First-run welcome dialog was shown (studio onboarding). */
    readonly welcomeSeen?: boolean;
    /** Guided tour step to resume at. */
    readonly tourStep?: number;
  };
  readonly sidebar?: { readonly collapsed?: boolean; readonly collapsedSpaceIds?: readonly string[] };
  readonly defaultProjectView?: string;
  readonly [key: string]: unknown;
}

export async function getUserPrefs(ctx: DomainContext): Promise<UserPrefs> {
  const [row] = await db
    .select({ prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(and(eq(userPrefs.orgId, ctx.orgId), eq(userPrefs.userId, ctx.userId)));
  return (row?.prefs ?? {}) as UserPrefs;
}

/** Shallow-merges `patch` into the stored prefs (top-level keys replace). */
export async function updateUserPrefs(ctx: DomainContext, patch: Partial<UserPrefs>): Promise<UserPrefs> {
  const [row] = await db
    .insert(userPrefs)
    .values({ orgId: ctx.orgId, userId: ctx.userId, prefs: patch as Record<string, unknown> })
    .onConflictDoUpdate({
      target: [userPrefs.orgId, userPrefs.userId],
      set: { prefs: sql`${userPrefs.prefs} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() },
    })
    .returning({ prefs: userPrefs.prefs });
  return (row?.prefs ?? {}) as UserPrefs;
}

export interface FavoriteRef {
  readonly entityType: FavoriteEntityType;
  readonly entityId: string;
  readonly position: string;
  /** For project favorites: `project` or `program`, so the sidebar shows programs with their icon and route. */
  readonly kind?: 'project' | 'program' | null;
}

async function kindsOf(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, 'project' | 'program'>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: projects.id, kind: projects.kind })
    .from(projects)
    .where(and(eq(projects.orgId, ctx.orgId), inArray(projects.id, [...ids])));
  return new Map(rows.map((row) => [row.id, row.kind]));
}

// Resolve the stored reference with its type and the reader's current rights, before pagination.
function visibleRefs(ctx: DomainContext, refs: typeof recents | typeof favorites) {
  const { entityId, entityType } = refs;
  const projects = visibleProjectIds(ctx);
  return and(
    eq(refs.orgId, ctx.orgId),
    eq(refs.userId, ctx.userId),
    or(
      and(eq(entityType, 'project'), inArray(entityId, projects)),
      and(
        eq(entityType, 'goal'),
        inArray(entityId, db.select({ id: goals.id }).from(goals).where(visibleGoalsWhere(ctx))),
      ),
      and(
        eq(entityType, 'dashboard'),
        inArray(entityId, db.select({ id: dashboards.id }).from(dashboards).where(visibleDashboards(ctx))),
      ),
      refs === recents
        ? and(eq(recents.entityType, 'task'), inArray(entityId, visibleTaskIds(ctx)))
        : or(
            and(
              eq(favorites.entityType, 'space'),
              inArray(entityId, db.select({ id: spaces.id }).from(spaces).where(visibleSpaces(ctx))),
            ),
            and(
              eq(favorites.entityType, 'view'),
              inArray(
                entityId,
                db
                  .select({ id: savedViews.id })
                  .from(savedViews)
                  .where(
                    and(
                      eq(savedViews.orgId, ctx.orgId),
                      or(isNull(savedViews.userId), eq(savedViews.userId, ctx.userId)),
                      or(isNull(savedViews.projectId), inArray(savedViews.projectId, projects)),
                    ),
                  ),
              ),
            ),
          ),
    ),
  );
}

export async function listFavorites(ctx: DomainContext): Promise<FavoriteRef[]> {
  const rows = await db
    .select({ entityType: favorites.entityType, entityId: favorites.entityId, position: favorites.position })
    .from(favorites)
    .where(visibleRefs(ctx, favorites))
    .orderBy(sql`${favorites.position} COLLATE "C"`);
  const kinds = await kindsOf(
    ctx,
    rows.filter((row) => row.entityType === 'project').map((row) => row.entityId),
  );
  return rows.map((row) => ({
    ...row,
    kind: row.entityType === 'project' ? (kinds.get(row.entityId) ?? 'project') : null,
  }));
}

export async function setFavorite(
  ctx: DomainContext,
  entityType: FavoriteEntityType,
  entityId: string,
  starred: boolean,
): Promise<void> {
  if (!starred) {
    await db
      .delete(favorites)
      .where(
        and(
          eq(favorites.userId, ctx.userId),
          eq(favorites.entityType, entityType),
          eq(favorites.entityId, entityId),
        ),
      );
    return;
  }
  const existing = await listFavorites(ctx);
  await db
    .insert(favorites)
    .values({
      orgId: ctx.orgId,
      userId: ctx.userId,
      entityType,
      entityId,
      position: rankAfter(existing.at(-1)?.position),
    })
    .onConflictDoNothing();
}

export async function recordVisit(
  ctx: DomainContext,
  entityType: RecentEntityType,
  entityId: string,
): Promise<void> {
  await db
    .insert(recents)
    .values({ orgId: ctx.orgId, userId: ctx.userId, entityType, entityId, visitedAt: new Date() })
    .onConflictDoUpdate({
      target: [recents.userId, recents.entityType, recents.entityId],
      set: { visitedAt: new Date() },
    });
}

export async function listRecents(
  ctx: DomainContext,
  entityType?: RecentEntityType,
  limit = 12,
): Promise<
  { entityType: RecentEntityType; entityId: string; visitedAt: string; kind: 'project' | 'program' | null }[]
> {
  const where = and(visibleRefs(ctx, recents), entityType ? eq(recents.entityType, entityType) : undefined);
  const rows = await db.select().from(recents).where(where).orderBy(desc(recents.visitedAt)).limit(limit);
  const kinds = await kindsOf(
    ctx,
    rows.filter((row) => row.entityType === 'project').map((row) => row.entityId),
  );
  return rows.map((row) => ({
    entityType: row.entityType,
    entityId: row.entityId,
    visitedAt: row.visitedAt.toISOString(),
    kind: row.entityType === 'project' ? (kinds.get(row.entityId) ?? 'project') : null,
  }));
}
