import type pg from 'pg';
import { createPgPool } from './client-pg';
import { previewRoot } from './preview-root';

type App = 'crm' | 'pm';
const pools = new Map<App, pg.Pool>();
const tables = {
  crm: ['boards', 'columns', 'workspaces', 'workspace_members', 'board_members', 'items'],
  pm: ['projects', 'project_members', 'tasks', 'statuses', 'favorites'],
};

/** Only configured Preview lists opt in. Never retry failed restricted work as owner. */
export function readerUrl(app: App, env: Record<string, string | undefined>) {
  if (env.VERCEL_ENV !== 'preview') return null;
  const value = env.WORKSPACE_READER_URL;
  if (env.VERCEL_GIT_COMMIT_REF === 'codex/isolated-release-workers') {
    if (value !== undefined) throw new Error('Shared reader disabled for isolated Preview');
    return null;
  }
  if (value === undefined && env.VERCEL_GIT_COMMIT_REF !== 'preview/closure-dec14') return null;
  const url = value && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.protocol !== 'postgresql:' ||
    !url.password ||
    url.username !== 'ks_' + app + '_list.umnaggtdhbchktjuqwef' ||
    !/^aws-\d+-us-west-1\.pooler\.supabase\.com$/.test(url.hostname) ||
    url.port !== '6543' ||
    url.pathname !== '/postgres' ||
    url.hash ||
    url.search !== '?sslmode=verify-full'
  )
    throw new Error('Invalid restricted Preview reader');
  return value as string;
}

export async function scopedRead<T>(
  app: App,
  orgId: string,
  url: string,
  read: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(orgId)) throw new Error('Missing workspace');
  let pool = pools.get(app);
  if (!pool) {
    // pg connection-string SSL parameters overwrite explicit CA options.
    const target = new URL(url);
    target.search = '';
    pool = createPgPool(target.href, {
      applicationName: 'ks-' + app + '-list',
      max: 2,
      trustedCa: previewRoot,
    });
    pools.set(app, pool);
  }
  const client = await pool.connect();
  let discard = true;
  try {
    await client.query('begin read only');
    const check = await client.query<{ safe: boolean }>(
      `
      select session_user=$1 and current_user=session_user and
       not exists (select from pg_roles where rolname=current_user and
         (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)) and
       not exists (select from unnest($2::text[]) t where not row_security_active(t::regclass)
         or not has_table_privilege(t,'SELECT') or has_table_privilege(t,'INSERT, UPDATE, DELETE, TRUNCATE'))
       as safe`,
      ['ks_' + app + '_list', tables[app].map((t) => app + '.' + t)],
    );
    if (check.rows[0]?.safe !== true) throw new Error('Unsafe workspace reader');
    await client.query('select set_config($1,$2,true)', [app + '.org_id', orgId]);
    const result = await read(client);
    await client.query('commit');
    discard = false;
    return result;
  } finally {
    if (discard) await client.query('rollback').catch(() => undefined);
    client.release(discard);
  }
}
