import { crmRead } from '@kitstak/db/crm-read';
import { membershipRoles } from '@/lib/org-permissions';
/**
 * CRM rows for the home page search: boards, items and pages. A person finds an item when they can
 * see its board, by the CRM's own rule (`visibleBoardsPredicate` in
 * apps/crm/src/server/services/access.ts, written out again here in SQL):
 *   - owners and admins: every board of the organization;
 *   - guests: only boards they are a member of;
 *   - everyone else: boards they are a member of, or main boards in a workspace that is open or
 *     that they belong to.
 * Only an item's name is matched and shown. Its other cells (emails, amounts, notes) are not read.
 */
import { sourceAccess, searchRoles } from '../permissions';
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { parseOrgRole, type OrgRole } from '@kitstak/pm-bridge/permissions';
import { pagesFor } from '@/lib/search/pages';
import type { SearchKind, SearchResult } from '@/lib/search/types';
import {
  ROWS_PER_KIND,
  bestFirst,
  label,
  matchesRecord,
  subtitleOf,
  text,
  type SearchSource,
} from '../context';

type Row = Record<string, unknown> & { readonly id: string };

/** WHERE fragment for boards (alias `b`) the person can see. */
function visibleBoards(role: OrgRole, orgId: string, userId: string, readAll: boolean): SQL {
  const base = sql`b.org_id = ${orgId}::uuid and b.deleted_at is null`;
  if (readAll) return base;
  const boardMember = sql`exists (select 1 from ${crmRead.board_members(orgId)} bm where bm.board_id = b.id and bm.org_id = b.org_id and bm.user_id = ${userId}::uuid)`;
  if (role === 'guest') return sql`${base} and ${boardMember}`;
  const workspaceVisible = sql`exists (
    select 1 from ${crmRead.workspaces(orgId)} w
     where w.id = b.workspace_id and w.org_id = b.org_id
       and (w.kind = 'open' or exists (select 1 from ${crmRead.workspace_members(orgId)} wm where wm.workspace_id = w.id and wm.org_id = w.org_id and wm.user_id = ${userId}::uuid)))`;
  return sql`${base} and (${boardMember} or (b.privacy = 'main' and ${workspaceVisible}))`;
}

/** An account reads as a customer and a contact as a person; anything else is an item of its board. */
function itemKind(boardKind: unknown): SearchKind {
  if (boardKind === 'accounts') return 'customer';
  if (boardKind === 'contacts') return 'person';
  return 'item';
}

export const searchCrm: SearchSource = async (ctx) => {
  const membership = parseOrgRole(ctx.orgRoleRaw);
  if (!membership) return [];
  const {
    check: can,
    active,
    assignments,
  } = await sourceAccess(ctx, 'crm', searchRoles(membershipRoles(ctx.orgRoleRaw).map((r) => 'crm.' + r)));
  // CRM derives workspace membership from actual templates. A custom-only user
  // needs an explicit board relationship, even with an old admin session.
  const role = active
    ? (parseOrgRole(
        assignments
          .filter((a) => a.permissions.length && Object.values(a.scopes ?? {}).every((v) => v === 'all'))
          .map((a) => a.role.replace(/^crm\./, ''))
          .join(','),
      ) ?? 'guest')
    : membership;
  const readAll = (role === 'owner' || role === 'admin') && can('crm.boards.read_all');
  const canBoards = can('crm.boards.read');
  const canItems = can('crm.items.read');
  if (!canBoards && !canItems) return [];
  const root = `${ctx.appUrl.crm}/${encodeURIComponent(ctx.orgSlug)}`;
  const visible = visibleBoards(role, ctx.orgId, ctx.userId, readAll);

  const [boards, items, deals] = await Promise.all([
    ctx.db.execute<Row>(sql`
      select b.id, b.name, b.kind::text as kind, w.name as workspace
        from ${crmRead.boards(ctx.orgId)} b
        left join ${crmRead.workspaces(ctx.orgId)} w on w.id = b.workspace_id and w.org_id = b.org_id
       where ${visible} and ${canBoards}
         and b.archived_at is null
         and ${matchesRecord(ctx, sql`b.id`, [sql`b.name`])}
       order by ${bestFirst(ctx.query, sql`b.name`)}, b.name
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<Row>(sql`
      select i.id, i.name, i.board_id, case when ${canBoards} then b.name end as board,
          b.kind::text as board_kind, case when ${canBoards} then g.title end as group_title
        from ${crmRead.items(ctx.orgId)} i
        join ${crmRead.boards(ctx.orgId)} b on b.id = i.board_id and b.org_id=i.org_id
        left join ${crmRead.groups(ctx.orgId)} g on g.id = i.group_id and g.org_id=i.org_id
       where i.org_id = ${ctx.orgId}::uuid
         and ${canItems} and i.deleted_at is null
         and i.archived_at is null
         and i.parent_item_id is null
         and ${visible}
         and b.archived_at is null
         and ${matchesRecord(ctx, sql`i.id`, [sql`i.name`])}
       order by ${bestFirst(ctx.query, sql`i.name`)}, i.updated_at desc
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<{ live: boolean } & Record<string, unknown>>(sql`
      select exists (select 1 from ${crmRead.boards(ctx.orgId)} b where ${visible} and b.archived_at is null and b.kind::text = 'deals') as live`),
  ]);

  const gates = new Set<string>();
  if (role !== 'guest') gates.add('member');
  if (readAll) gates.add('admin');
  if (canBoards && canItems && role !== 'guest' && deals.rows[0]?.live) gates.add('deals');
  const pages = pagesFor('crm', gates, (path) => `${root}${path}`);

  const boardRows: SearchResult[] = boards.rows.map((row) => ({
    id: row.id,
    app: 'crm',
    kind: 'board',
    title: text(row.name) ?? 'Board',
    subtitle: subtitleOf(row.workspace, row.kind === 'custom' ? null : label(row.kind)),
    href: `${root}/boards/${encodeURIComponent(row.id)}`,
  }));

  const itemRows: SearchResult[] = items.rows.map((row) => {
    const id = encodeURIComponent(row.id);
    const kind = itemKind(row.board_kind);
    const href =
      kind === 'customer'
        ? `${root}/crm/accounts/${id}`
        : kind === 'person'
          ? `${root}/crm/contacts/${id}`
          : `${root}/boards/${encodeURIComponent(text(row.board_id) ?? '')}?item=${id}`;
    return {
      id: row.id,
      app: 'crm',
      kind,
      title: text(row.name) ?? 'Item',
      subtitle: subtitleOf(row.board, row.group_title),
      href,
    };
  });

  return [...pages, ...boardRows, ...itemRows];
};
