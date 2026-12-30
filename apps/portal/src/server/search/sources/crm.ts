import { requestAddress } from '@kitstak/auth/request-address';
import { crmNetworkAllows } from '@kitstak/db/crm-viewer';
import { crmBoardViewer, crmRead, crmVisibleBoards } from '@kitstak/db/crm-read';
import { membershipRoles } from '@/lib/org-permissions';
/**
 * CRM rows for the home page search: boards, items and pages. A person finds an item when they can
 * see its board, by the CRM's own rule (`crmVisibleBoards` in `@kitstak/db/crm-read`, the copy every
 * sibling server shares):
 *   - owners and admins: every board of the organization;
 *   - guests: only boards they are a member of;
 *   - everyone else: boards they are a member of, or main boards in a workspace that is open or
 *     that they belong to.
 * Only an item's name is matched and shown. Its other cells (emails, amounts, notes) are not read.
 */
import { sourceAccess, searchRoles } from '../permissions';
import 'server-only';
import { sql } from 'drizzle-orm';
import { parseOrgRole } from '@kitstak/pm-bridge/permissions';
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

/** An account reads as a customer and a contact as a person; anything else is an item of its board. */
function itemKind(boardKind: unknown): SearchKind {
  if (boardKind === 'accounts') return 'customer';
  if (boardKind === 'contacts') return 'person';
  return 'item';
}

export const searchCrm: SearchSource = async (ctx) => {
  const membership = parseOrgRole(ctx.orgRoleRaw);
  if (!membership) return [];
  // The network allow list of the CRM covers its rows here too (F-258).
  if (!(await crmNetworkAllows(ctx.db, ctx.orgId, requestAddress))) return [];
  const {
    check: can,
    active,
    assignments,
  } = await sourceAccess(ctx, 'crm', searchRoles(membershipRoles(ctx.orgRoleRaw).map((r) => 'crm.' + r)));
  // CRM derives workspace membership from actual templates. A custom-only user
  // needs an explicit board relationship, even with an old admin session.
  const viewer = crmBoardViewer({
    orgId: ctx.orgId,
    userId: ctx.userId,
    membership,
    coreRoles: active,
    assignments,
    can,
  });
  const { role, readAll, boards: canBoards, items: canItems } = viewer;
  if (!canBoards && !canItems) return [];
  const root = `${ctx.appUrl.crm}/${encodeURIComponent(ctx.orgSlug)}`;
  const visible = crmVisibleBoards(viewer);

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
