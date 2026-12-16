/**
 * Crew rows for the home page search: people and pages. Access is Crew's own rule
 * (`resolveCrewAccess`), and the people a person finds are the people Crew would list for them:
 * a lead finds only their own crew, a supervisor tied to sites finds only people of those sites.
 * Only names, numbers and the home site are read. Email, phone and pay never are.
 */
import { sourceAccess, searchRoles } from '../permissions';
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { crewUrls, resolveCrewAccess, type BridgeExecutor } from '@kitstak/crew-bridge';
import { pagesFor } from '@/lib/search/pages';
import type { SearchResult } from '@/lib/search/types';
import {
  ROWS_PER_KIND,
  bestFirst,
  keywordsOf,
  label,
  matchesRecord,
  subtitleOf,
  text,
  type SearchSource,
} from '../context';

type PersonRow = Record<string, unknown> & { readonly id: string };

export const searchCrew: SearchSource = async (ctx) => {
  const access = await resolveCrewAccess(ctx.db as unknown as BridgeExecutor, {
    orgId: ctx.orgId,
    userId: ctx.userId,
  });
  if (access.role === 'none' && !access.assignments?.length) return [];
  const { check: can, where } = await sourceAccess(ctx, 'crew', searchRoles(['crew.' + access.role]));
  if (!can('crew.workspace.read')) return [];
  const urls = crewUrls(ctx.appUrl.crew);
  const root = ctx.appUrl.crew;

  const gates = new Set<string>();
  if (can('crew.people.manage')) gates.add('desk');
  if (can('crew.settings.manage')) gates.add('admin');
  // Plan is for a lead and up; a viewer ranks below a lead. Skills is for everyone but a lead.
  if (can('crew.plan.read')) gates.add('plan');
  if (access.role !== 'lead') gates.add('all-crew');
  const pages = pagesFor('crew', gates, (path) => `${root}${path}`);

  // The same narrowing as Crew's own people list (apps/crew/src/server/domain/people.ts, peopleScope).
  let scope: SQL = sql`true`;
  if (access.role === 'lead') {
    const independent = access.independentSites ?? [];
    if (!access.linkedPersonId && !independent.length) return pages;
    const direct = independent.length
      ? sql`p.home_site_id in (${sql.join(
          independent.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : sql`false`;
    scope = sql`(${direct} or p.lead_person_id = ${access.linkedPersonId}::uuid)`;
  }
  if (access.siteIds !== null) {
    if (access.siteIds.length === 0) return pages;
    scope = sql`${scope} and p.home_site_id in (${sql.join(
      access.siteIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`;
  }

  const people = await ctx.db.execute<PersonRow>(sql`
    select p.id, p.first_name, p.last_name, p.preferred_name, p.number, p.kind, p.status, s.name as site
      from crew.people p
      left join crew.sites s on s.id = p.home_site_id and s.org_id = p.org_id
     where p.org_id = ${ctx.orgId}::uuid
       and p.deleted_at is null
       and ${scope} and ${where('crew.workspace.read', { site: sql`p.home_site_id` })}
       and ${matchesRecord(ctx, sql`p.id`, [sql`p.first_name`, sql`p.preferred_name`, sql`p.last_name`, sql`p.number`])}
     order by ${bestFirst(ctx.query, sql`p.last_name`)}, (p.status = 'active') desc, p.last_name, p.first_name
     limit ${ROWS_PER_KIND}`);

  const personRows: SearchResult[] = people.rows.map((row) => {
    const first = text(row.preferred_name) ?? text(row.first_name);
    return {
      id: row.id,
      app: 'crew',
      kind: 'person',
      title: [first, text(row.last_name)].filter(Boolean).join(' ') || 'Person',
      subtitle: subtitleOf(row.site, label(row.kind), row.status === 'active' ? null : label(row.status)),
      href: urls.person(row.id),
      // The given name still finds a person who goes by another, and so does their number.
      ...keywordsOf(row.first_name, row.number),
    };
  });

  return [...pages, ...personRows];
};
