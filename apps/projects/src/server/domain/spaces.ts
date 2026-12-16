/** Spaces: team / department groupings of projects shown in the sidebar. */
import 'server-only';
import { and, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { db, type Executor, type Transaction } from '@/server/db';
import { projectMembers, projects, spaces, type Space } from '@/server/db/schema';
import { forbidden, invalid, notFound } from '@/server/errors';
import { rankAfter } from '@/lib/rank';
import type { SpaceDTO } from '@/lib/types';
import { cleanText, iso, type DomainContext } from './_shared';
import { implicitProjectReach } from '@kitstak/pm-bridge/permissions';
import { readsWorkspaceRows, requireOrg, visibleProjectsWhere } from './access';
import { logActivity } from './activity';

function toDTO(row: Space, projectCount: number): SpaceDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    color: row.color,
    icon: row.icon,
    position: row.position,
    isPrivate: row.isPrivate,
    archivedAt: iso(row.archivedAt),
    projectCount,
  };
}

export function visibleSpaces(ctx: DomainContext) {
  return and(
    eq(spaces.orgId, ctx.orgId),
    isNull(spaces.deletedAt),
    implicitProjectReach(ctx.assignments, ctx.orgRole, 'private') === 'all'
      ? undefined
      : or(
          readsWorkspaceRows(ctx, 'space:manage')
            ? or(eq(spaces.isPrivate, false), eq(spaces.createdBy, ctx.userId))
            : undefined,
          inArray(
            spaces.id,
            db
              .select({ spaceId: projects.spaceId })
              .from(projects)
              .where(visibleProjectsWhere(ctx, { kind: 'any' })),
          ),
        ),
  );
}

// Moving a visible project into an unreadable space would make that space visible.
export async function requireVisibleSpace(ctx: DomainContext, id: string, executor: Executor) {
  const [space] = await executor
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, id), visibleSpaces(ctx)))
    .for('key share');
  if (!space) throw invalid('That space no longer exists.');
}

export async function listSpaces(
  ctx: DomainContext,
  options: { includeArchived?: boolean } = {},
): Promise<SpaceDTO[]> {
  const rows = await db
    .select()
    .from(spaces)
    .where(and(visibleSpaces(ctx), options.includeArchived ? undefined : isNull(spaces.archivedAt)))
    .orderBy(sql`${spaces.position} COLLATE "C"`);
  const counts = await db
    .select({ spaceId: projects.spaceId, n: sql<number>`count(*)::int` })
    .from(projects)
    // Open work only, the same set the Projects page shows under Active: completed and archived projects stay out of the count.
    .where(
      and(
        visibleProjectsWhere(ctx),
        isNull(projects.archivedAt),
        eq(projects.isTemplate, false),
        notInArray(projects.status, ['completed', 'archived']),
      ),
    )
    .groupBy(projects.spaceId);
  const byId = new Map(counts.map((row) => [row.spaceId, Number(row.n)]));
  return rows.map((row) => toDTO(row, byId.get(row.id) ?? 0));
}

export interface SpaceInput {
  readonly name: string;
  readonly description?: string | null;
  readonly color?: string;
  readonly icon?: string;
  readonly isPrivate?: boolean;
}

export async function createSpace(ctx: DomainContext, input: SpaceInput): Promise<SpaceDTO> {
  requireOrg(ctx, 'space:manage');
  const name = cleanText(input.name);
  if (!name) throw invalid('Give the space a name.', { name: 'Give the space a name.' });
  const [row] = await db.transaction(async (tx) => {
    const [last] = await tx
      .select({ position: spaces.position })
      .from(spaces)
      .where(eq(spaces.orgId, ctx.orgId))
      .orderBy(sql`${spaces.position} COLLATE "C" desc`)
      .limit(1);
    const inserted = await tx
      .insert(spaces)
      .values({
        orgId: ctx.orgId,
        name: name.slice(0, 80),
        description: cleanText(input.description),
        color: input.color ?? 'blue',
        icon: input.icon ?? 'folder',
        isPrivate: input.isPrivate ?? false,
        position: rankAfter(last?.position),
        createdBy: ctx.userId,
      })
      .returning();
    await logActivity(tx, ctx, {
      verb: 'space.created',
      entityType: 'space',
      entityId: inserted[0].id,
      after: { name },
    });
    return inserted;
  });
  return toDTO(row, 0);
}

const attached = (ctx: DomainContext, spaceId: string) =>
  and(eq(projects.orgId, ctx.orgId), eq(projects.spaceId, spaceId));

/** Readers can see a space through one project. Changing the whole space requires
 * visibility of all its live projects.
 * Lock the space first (matching the key-share lock on new attachments), then
 * its projects and the membership rows that may grant private access. Recheck
 * visibility in a fresh statement after any concurrent change has committed. */
async function lockEditableSpace(tx: Transaction, ctx: DomainContext, spaceId: string) {
  const [space] = await tx
    .select()
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), visibleSpaces(ctx)))
    .for('update');
  if (!space) throw notFound('That space');
  const all = attached(ctx, spaceId);
  await tx.select({ id: projects.id }).from(projects).where(all).orderBy(projects.id).for('update');
  await tx
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.orgId, ctx.orgId),
        eq(projectMembers.userId, ctx.userId),
        inArray(projectMembers.projectId, tx.select({ id: projects.id }).from(projects).where(all)),
      ),
    )
    .orderBy(projectMembers.projectId)
    .for('key share');
  const [hidden] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(all, isNull(projects.deletedAt), sql`(${visibleProjectsWhere(ctx, { kind: 'any' })}) is not true`),
    )
    .limit(1);
  if (hidden) throw forbidden('Ask a workspace administrator to change this space.');
  return space;
}

export async function updateSpace(
  ctx: DomainContext,
  spaceId: string,
  patch: Partial<SpaceInput> & { readonly position?: string; readonly archived?: boolean },
): Promise<SpaceDTO> {
  requireOrg(ctx, 'space:manage');
  const set: Partial<typeof spaces.$inferInsert> = { updatedAt: new Date() };
  if (patch.name !== undefined) {
    const name = cleanText(patch.name);
    if (!name) throw invalid('Give the space a name.', { name: 'Give the space a name.' });
    set.name = name.slice(0, 80);
  }
  if (patch.description !== undefined) set.description = cleanText(patch.description);
  if (patch.color !== undefined) set.color = patch.color;
  if (patch.icon !== undefined) set.icon = patch.icon;
  if (patch.isPrivate !== undefined) set.isPrivate = patch.isPrivate;
  if (patch.position !== undefined) set.position = patch.position;
  if (patch.archived !== undefined) set.archivedAt = patch.archived ? new Date() : null;
  const [row] = await db.transaction(async (tx) => {
    const current = await lockEditableSpace(tx, ctx, spaceId);
    const updated = await tx
      .update(spaces)
      .set(set)
      .where(and(eq(spaces.id, spaceId), visibleSpaces(ctx)))
      .returning();
    if (!updated.length) throw notFound('That space');
    await logActivity(tx, ctx, {
      verb: 'space.updated',
      entityType: 'space',
      entityId: spaceId,
      before: { name: current.name },
      after: { name: updated[0].name },
    });
    return updated;
  });
  const all = await listSpaces(ctx, { includeArchived: true });
  return all.find((space) => space.id === row.id) ?? toDTO(row, 0);
}

/** Deletes a space; its projects stay and become ungrouped. */
export async function deleteSpace(ctx: DomainContext, spaceId: string): Promise<void> {
  requireOrg(ctx, 'space:manage');
  await db.transaction(async (tx) => {
    const current = await lockEditableSpace(tx, ctx, spaceId);
    // Verify current space visibility before removing the links that may confer it.
    const [deleted] = await tx
      .update(spaces)
      .set({ deletedAt: new Date() })
      .where(and(eq(spaces.id, spaceId), visibleSpaces(ctx)))
      .returning({ id: spaces.id });
    if (!deleted) throw notFound('That space');
    await tx
      .update(projects)
      .set({ spaceId: null })
      .where(and(attached(ctx, spaceId), visibleProjectsWhere(ctx, { kind: 'any' })));
    await logActivity(tx, ctx, {
      verb: 'space.deleted',
      entityType: 'space',
      entityId: spaceId,
      before: { name: current.name },
    });
  });
}
