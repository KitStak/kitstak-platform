/** Per-user preferences, favorites (stars) and recents. */
import 'server-only';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { personalUrl, scopedPersonal } from '@kitstak/db/workspace-reader';
import { drizzle } from 'drizzle-orm/node-postgres';
import { requireProject, requireTask } from './access';
import { notFound } from '@/server/errors';
import { currentUnitOfWork } from '@/server/db/unit-of-work';
import { db, schema, type Executor } from '@/server/db';
import {
  dashboards,
  goals,
  savedViews,
  spaces,
  favorites,
  projects,
  recents,
  userPrefs,
  type FavoriteEntityType,
  type RecentEntityType,
} from '@/server/db/schema';
import type { NotificationKind } from '@/lib/constants';
import { rankAfter } from '@/lib/rank';
import type { DomainContext } from './_shared';

async function personal<T>(ctx: DomainContext, work: (executor: Executor) => Promise<T>) {
  const url = personalUrl('pm', process.env);
  if (!url) return work(db);
  if (currentUnitOfWork()) throw new Error('Cannot leave the current transaction');
  return scopedPersonal('pm', ctx.orgId, ctx.userId, url, (client) => work(drizzle(client, { schema })));
}

async function checkTarget(
  executor: Executor,
  ctx: DomainContext,
  type: FavoriteEntityType | RecentEntityType,
  id: string,
) {
  if (type === 'project') return requireProject(ctx, { id }, 'project:read', executor);
  if (type === 'task') return requireTask(ctx, id, 'project:read', executor);
  if (type === 'view' || type === 'dashboard') {
    const [target] =
      type === 'view'
        ? await executor
            .select({ projectId: savedViews.projectId })
            .from(savedViews)
            .where(
              and(
                eq(savedViews.id, id),
                eq(savedViews.orgId, ctx.orgId),
                or(isNull(savedViews.userId), eq(savedViews.userId, ctx.userId)),
              ),
            )
        : await executor
            .select({ projectId: dashboards.projectId })
            .from(dashboards)
            .where(and(eq(dashboards.id, id), eq(dashboards.orgId, ctx.orgId), isNull(dashboards.deletedAt)));
    if (!target) throw notFound('That item');
    if (target.projectId) await requireProject(ctx, { id: target.projectId }, 'project:read', executor);
    return;
  }
  const table = type === 'space' ? spaces : goals;
  const [target] = await executor
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, id), eq(table.orgId, ctx.orgId), isNull(table.deletedAt)));
  if (!target) throw notFound('That item');
}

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
  return personal(ctx, async (executor) => {
    const [row] = await executor
      .select({ prefs: userPrefs.prefs })
      .from(userPrefs)
      .where(and(eq(userPrefs.orgId, ctx.orgId), eq(userPrefs.userId, ctx.userId)));
    return (row?.prefs ?? {}) as UserPrefs;
  });
}

/** Shallow-merges `patch` into the stored prefs (top-level keys replace). */
export async function updateUserPrefs(ctx: DomainContext, patch: Partial<UserPrefs>): Promise<UserPrefs> {
  return personal(ctx, async (executor) => {
    const [row] = await executor
      .insert(userPrefs)
      .values({ orgId: ctx.orgId, userId: ctx.userId, prefs: patch as Record<string, unknown> })
      .onConflictDoUpdate({
        target: [userPrefs.orgId, userPrefs.userId],
        set: { prefs: sql`${userPrefs.prefs} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() },
      })
      .returning({ prefs: userPrefs.prefs });
    return (row?.prefs ?? {}) as UserPrefs;
  });
}

export interface FavoriteRef {
  readonly entityType: FavoriteEntityType;
  readonly entityId: string;
  readonly position: string;
  /** For project favorites: `project` or `program`, so the sidebar shows programs with their icon and route. */
  readonly kind?: 'project' | 'program' | null;
}

async function kindsOf(
  executor: Executor,
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, 'project' | 'program'>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ id: projects.id, kind: projects.kind })
    .from(projects)
    .where(and(eq(projects.orgId, ctx.orgId), inArray(projects.id, [...ids])));
  return new Map(rows.map((row) => [row.id, row.kind]));
}

export async function listFavorites(ctx: DomainContext): Promise<FavoriteRef[]> {
  return personal(ctx, (executor) => readFavorites(executor, ctx));
}
async function readFavorites(executor: Executor, ctx: DomainContext) {
  const rows = await executor
    .select({ entityType: favorites.entityType, entityId: favorites.entityId, position: favorites.position })
    .from(favorites)
    .where(and(eq(favorites.orgId, ctx.orgId), eq(favorites.userId, ctx.userId)))
    .orderBy(sql`${favorites.position} COLLATE "C"`);
  const kinds = await kindsOf(
    executor,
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
  return personal(ctx, async (executor) => {
    if (!starred) {
      await executor
        .delete(favorites)
        .where(
          and(
            eq(favorites.orgId, ctx.orgId),
            eq(favorites.userId, ctx.userId),
            eq(favorites.entityType, entityType),
            eq(favorites.entityId, entityId),
          ),
        );
      return;
    }
    await checkTarget(executor, ctx, entityType, entityId);
    const existing = await readFavorites(executor, ctx);
    await executor
      .insert(favorites)
      .values({
        orgId: ctx.orgId,
        userId: ctx.userId,
        entityType,
        entityId,
        position: rankAfter(existing.at(-1)?.position),
      })
      .onConflictDoNothing();
  });
}

export async function recordVisit(
  ctx: DomainContext,
  entityType: RecentEntityType,
  entityId: string,
): Promise<void> {
  return personal(ctx, async (executor) => {
    await checkTarget(executor, ctx, entityType, entityId);
    await executor
      .insert(recents)
      .values({ orgId: ctx.orgId, userId: ctx.userId, entityType, entityId, visitedAt: new Date() })
      .onConflictDoUpdate({
        target: [recents.userId, recents.entityType, recents.entityId],
        setWhere: eq(recents.orgId, ctx.orgId),
        set: { visitedAt: new Date() },
      });
  });
}

export async function listRecents(
  ctx: DomainContext,
  entityType?: RecentEntityType,
  limit = 12,
): Promise<
  { entityType: RecentEntityType; entityId: string; visitedAt: string; kind: 'project' | 'program' | null }[]
> {
  return personal(ctx, async (executor) => {
    const where = entityType
      ? and(eq(recents.orgId, ctx.orgId), eq(recents.userId, ctx.userId), eq(recents.entityType, entityType))
      : and(eq(recents.orgId, ctx.orgId), eq(recents.userId, ctx.userId));
    const rows = await executor
      .select()
      .from(recents)
      .where(where)
      .orderBy(desc(recents.visitedAt))
      .limit(limit);
    const kinds = await kindsOf(
      executor,
      ctx,
      rows.filter((row) => row.entityType === 'project').map((row) => row.entityId),
    );
    return rows.map((row) => ({
      entityType: row.entityType,
      entityId: row.entityId,
      visitedAt: row.visitedAt.toISOString(),
      kind: row.entityType === 'project' ? (kinds.get(row.entityId) ?? 'project') : null,
    }));
  });
}
