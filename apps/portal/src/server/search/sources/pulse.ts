/**
 * Pulse rows for the home page search: jobs, clients and pages. Access is Pulse's own rule
 * (`resolvePulseAccess`): a person with no Pulse role gets nothing, a person who does not see money
 * gets no client pages or money pages. Rows never carry prices, costs or margins.
 */
import { sourceAccess, searchRoles } from '../permissions';
import 'server-only';
import { sql } from 'drizzle-orm';
import { pulseUrls, resolvePulseAccess, type BridgeExecutor } from '@kitstak/pulse-bridge';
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

interface JobRow {
  readonly id: string;
  readonly number: string | null;
  readonly name: string | null;
  readonly status: string | null;
  readonly client: string | null;
  readonly extra: string | null;
}

interface ClientRow {
  readonly id: string;
  readonly name: string | null;
  readonly code: string | null;
  readonly status: string | null;
}

export const searchPulse: SearchSource = async (ctx) => {
  const access = await resolvePulseAccess(ctx.db as unknown as BridgeExecutor, {
    orgId: ctx.orgId,
    userId: ctx.userId,
  });
  const {
    check: can,
    where,
    denies,
  } = await sourceAccess(
    ctx,
    'pulse',
    searchRoles(['pulse.' + access.role, ...(access.seesMoney ? ['pulse.sees_money'] : [])]),
  );
  if (!can('pulse.workspace.read')) return [];
  const urls = pulseUrls(ctx.appUrl.pulse);
  const office = access.role !== 'supervisor';
  // Pulse's own search calls this "sees the catalog": money, and a role that has the Profit page.
  const seesCatalog = can('pulse.money.read') && !denies.includes('pulse.money') && office;

  const gates = new Set<string>();
  if (office) gates.add('office');
  if (seesCatalog) gates.add('money');
  if (can('pulse.production.log')) gates.add('log');
  if (can('pulse.jobs.manage')) gates.add('manage');
  const pages = pagesFor('pulse', gates, (path) => urls.path(path));

  const [jobs, clients] = await Promise.all([
    ctx.db.execute<JobRow & Record<string, unknown>>(sql`
      select j.id, j.number, j.name, j.status, c.name as client,
             concat_ws(' ', j.kit_name, j.kit_sku, j.po_number, c.code) as extra
        from pulse.jobs j
        join pulse.clients c on c.id = j.client_id and c.org_id = j.org_id
       where j.org_id = ${ctx.orgId}::uuid
         and ${where('pulse.workspace.read', {})} and j.deleted_at is null
         and ${matchesRecord(ctx, sql`coalesce(nullif(j.number::text,''), j.id::text)`, [sql`j.number`, sql`j.name`, sql`c.name`, sql`c.code`, sql`j.kit_name`, sql`j.kit_sku`, sql`j.po_number`])}
       order by ${bestFirst(ctx.query, sql`j.number`)}, ${bestFirst(ctx.query, sql`j.name`)}, (j.status in ('active', 'on_hold')) desc, j.updated_at desc
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<ClientRow & Record<string, unknown>>(sql`
      select c.id, c.name, c.code, c.status
        from pulse.clients c
       where c.org_id = ${ctx.orgId}::uuid
         and ${where('pulse.workspace.read', {})} and c.deleted_at is null
         and ${matchesRecord(ctx, seesCatalog ? sql`c.id` : sql`c.name`, [sql`c.name`, sql`c.code`])}
       order by ${bestFirst(ctx.query, sql`c.name`)}, (c.status = 'active') desc, c.name
       limit ${ROWS_PER_KIND}`),
  ]);

  const jobRows: SearchResult[] = jobs.rows.map((row) => {
    const number = text(row.number);
    const name = text(row.name);
    return {
      id: row.id,
      app: 'pulse',
      kind: 'job',
      title: [number, name].filter(Boolean).join(' ') || 'Job',
      subtitle: subtitleOf(row.client, label(row.status)),
      href: urls.job(number ?? row.id),
      ...keywordsOf(row.extra),
    };
  });

  const clientRows: SearchResult[] = clients.rows.map((row) => {
    const name = text(row.name) ?? 'Client';
    return {
      id: row.id,
      app: 'pulse',
      kind: 'customer',
      title: name,
      subtitle: subtitleOf(row.code, row.status === 'active' ? null : label(row.status)),
      // Without the money view there is no client page: the link shows the client's jobs instead.
      href: seesCatalog
        ? urls.client({ pulseClientId: row.id })
        : urls.path(`/jobs?tab=all&q=${encodeURIComponent(name)}`),
    };
  });

  return [...pages, ...jobRows, ...clientRows];
};
