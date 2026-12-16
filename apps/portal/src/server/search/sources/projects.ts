/**
 * Projects rows for the home page search: projects, programs, tasks and pages. A person finds the
 * projects Projects would list for them (`visibleProjects`, the same rule as the app): private
 * projects only for their members and owner, and a guest only the projects they were added to. A
 * task is found when its project is.
 */
import { searchChecker, sourceAccess, searchRoles } from '../permissions';
import 'server-only';
import { sql } from 'drizzle-orm';
import { visibleProjects } from '@kitstak/pm-bridge';
import {
  parseOrgRole,
  projectOrgRole,
  effectiveProjectRole,
  isProjectRole,
} from '@kitstak/pm-bridge/permissions';
import { pagesFor } from '@/lib/search/pages';
import type { SearchResult } from '@/lib/search/types';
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

const key = (value: unknown): string => encodeURIComponent(text(value) ?? '');

export const searchProjects: SearchSource = async (ctx) => {
  const membership = parseOrgRole(ctx.orgRoleRaw);
  if (!membership) return [];
  const grants = await sourceAccess(ctx, 'projects', searchRoles(['projects.' + membership]));
  if (grants.active && !grants.assignments.length) return [];
  const assignments = grants.active ? grants.assignments : undefined;
  // Keep the SQL visibility predicate for ranking, then check the effective role on the actual project.
  const relationship = sql`p.id as project_id, p.visibility, p.owner_id,
    (select m.role from pm.project_members m where m.project_id = p.id and m.org_id = p.org_id and m.user_id = ${ctx.userId}::uuid) as member_role`;
  const mayRead = (row: Row) => {
    const effective = effectiveProjectRole({
      orgRole: projectOrgRole(assignments, membership, String(row.project_id)),
      memberRole: isProjectRole(row.member_role) ? row.member_role : null,
      visibility: String(row.visibility),
      isProjectOwner: row.owner_id === ctx.userId,
    });
    return (
      !!effective &&
      searchChecker(ctx, 'projects', searchRoles(['projects.project_' + effective]))('projects.projects.read')
    );
  };
  const root = ctx.appUrl.projects;
  const visible = sql`${visibleProjects({ role: membership, grants: assignments }, ctx.userId)} and ${grants.where('projects.projects.read', { project: sql`p.id` })}`;

  const [projects, tasks, programs] = await Promise.all([
    ctx.db.execute<Row>(sql`
      select ${relationship}, p.id, p.key, p.name, p.kind, p.status
        from pm.projects p
       where p.org_id = ${ctx.orgId}::uuid
         and ${visible}
         and p.archived_at is null
         and p.is_template = false
         and ${matchesRecord(ctx, sql`p.key`, [sql`p.name`, sql`p.key`])}
       order by ${bestFirst(ctx.query, sql`p.name`)}, (p.status = 'active') desc, p.name
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<Row>(sql`
      select ${relationship}, t.id, t.number, t.title, t.kind, p.key, p.name as project, p.kind as project_kind, s.name as status
        from pm.tasks t
        join pm.projects p on p.id = t.project_id and p.org_id = t.org_id
        left join pm.statuses s on s.id = t.status_id and s.org_id = t.org_id
       where t.org_id = ${ctx.orgId}::uuid
         and t.deleted_at is null
         and ${visible}
         and p.archived_at is null
         and p.is_template = false
         and ${matchesRecord(ctx, sql`t.number`, [sql`t.title`, sql`p.key || '-' || t.number`], sql`p.key`)}
       order by ${bestFirst(ctx.query, sql`t.title`)}, (t.completed_at is null) desc, t.updated_at desc
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<{ live: boolean } & Record<string, unknown>>(sql`
      select exists (
        select 1 from pm.projects p
         where p.org_id = ${ctx.orgId}::uuid and p.kind = 'program' and ${visible} and p.archived_at is null and p.is_template = false
      ) as live`),
  ]);

  const gates = new Set<string>(programs.rows[0]?.live ? ['programs'] : []);
  const pages = pagesFor('projects', gates, (path) => `${root}${path}`);

  const projectRows: SearchResult[] = projects.rows.filter(mayRead).map((row) => {
    const isProgram = row.kind === 'program';
    return {
      id: row.id,
      app: 'projects',
      kind: 'project',
      title: text(row.name) ?? 'Project',
      subtitle: subtitleOf(isProgram ? 'Program' : 'Project', row.key, label(row.status)),
      href: `${root}/${isProgram ? 'programs' : 'p'}/${key(row.key)}`,
      keywords: [text(row.key) ?? ''],
    };
  });

  const taskRows: SearchResult[] = tasks.rows.filter(mayRead).map((row) => {
    const ref = `${text(row.key) ?? ''}-${text(row.number) ?? ''}`;
    return {
      id: row.id,
      app: 'projects',
      kind: 'task',
      title: text(row.title) ?? 'Task',
      subtitle: subtitleOf(ref, row.project, row.status),
      href: `${root}/${row.project_kind === 'program' ? 'programs' : 'p'}/${key(row.key)}/${key(row.number)}`,
      keywords: [ref],
    };
  });

  return [...pages, ...projectRows, ...taskRows];
};
