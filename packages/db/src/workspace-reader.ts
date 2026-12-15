import type pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createPgPool } from './client-pg';
import { previewRoot } from './preview-root';

type App = 'crm' | 'pm';
const pools = new Map<string, pg.Pool>();
const activeWorkspace = new AsyncLocalStorage<boolean>();
const tables = {
  crm: ['boards', 'columns', 'workspaces', 'workspace_members', 'board_members', 'items'],
  pm: ['projects', 'project_members', 'tasks', 'statuses', 'favorites'],
};

/** Only configured Preview lists opt in. Never retry failed restricted work as owner. */
export function readerUrl(app: App, env: Record<string, string | undefined>) {
  return restrictedUrl(app, env, 'list');
}

function restrictedUrl(app: App, env: Record<string, string | undefined>, purpose: 'list' | 'personal') {
  if (env.VERCEL_ENV !== 'preview') return null;
  const value = purpose === 'personal' ? env.PERSONAL_WORKSPACE_URL : env.WORKSPACE_READER_URL;
  const guarded = env.VERCEL_GIT_COMMIT_REF === 'preview/guarded-workflows';
  const suffix = purpose === 'personal' ? 'personal' : guarded ? 'directory' : 'list';
  if (
    value === undefined &&
    !guarded &&
    (purpose === 'personal' || env.VERCEL_GIT_COMMIT_REF !== 'preview/closure-dec14')
  )
    return null;
  return validateUrl(value, 'ks_' + app + '_' + suffix);
}

function validateUrl(value: string | undefined, role: string) {
  const url = value && URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.protocol !== 'postgresql:' ||
    !url.password ||
    url.username !== role + '.umnaggtdhbchktjuqwef' ||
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
  actorId?: string,
): Promise<T> {
  return workspaceTransaction(app, orgId, url, null, read, actorId);
}

const personalTables = {
  crm: ['favorites', 'recent_visits'],
  pm: ['favorites', 'recents', 'user_prefs'],
};
const lookupTables = {
  crm: [
    'boards',
    'workspaces',
    'workspace_members',
    'board_members',
    'items',
    'folders',
    'views',
    'dashboards',
  ],
  pm: ['projects', 'project_members', 'tasks', 'goals', 'spaces', 'saved_views', 'dashboards'],
};
export function personalUrl(app: App, env: Record<string, string | undefined>) {
  return restrictedUrl(app, env, 'personal');
}
export function scopedPersonal<T>(
  app: App,
  orgId: string,
  userId: string,
  url: string,
  work: (client: pg.PoolClient) => Promise<T>,
) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(userId)) throw new Error('Missing actor');
  return workspaceTransaction(app, orgId, url, userId, work);
}
async function workspaceTransaction<T>(
  app: App,
  orgId: string,
  url: string,
  userId: string | null,
  read: (client: pg.PoolClient) => Promise<T>,
  directoryActor?: string,
) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(orgId)) throw new Error('Missing workspace');
  if (activeWorkspace.getStore()) throw new Error('Pass the current workspace executor to nested operations');
  const role = new URL(url).username.split('.')[0]!;
  const expected = 'ks_' + app + '_';
  if (userId ? role !== expected + 'personal' : ![expected + 'list', expected + 'directory'].includes(role))
    throw new Error('Invalid workspace role');
  validateUrl(url, role);
  const guardedDirectory = role === 'ks_pm_directory';
  if (guardedDirectory && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(directoryActor ?? ''))
    throw new Error('Missing directory actor');
  let pool = pools.get(role);
  if (!pool) {
    // pg connection-string SSL parameters overwrite explicit CA options.
    const target = new URL(url);
    target.search = '';
    pool = createPgPool(target.href, {
      applicationName: role,
      max: 2,
      trustedCa: previewRoot,
    });
    pools.set(role, pool);
  }
  const client = await pool.connect();
  let discard = true;
  try {
    await client.query(userId ? 'begin' : 'begin read only');
    const check = await client.query<{ safe: boolean }>(
      `
      select session_user=$1 and current_user=session_user and
       (not $5::boolean or exists(select from pg_policy p
         join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
         where n.nspname='pm' and c.relname='favorites' and p.polname='ks_directory_actor'
         and not p.polpermissive and p.polcmd='r' and p.polqual is not null
         and current_user::regrole=any(p.polroles))) and
       not exists (select from pg_roles where rolname=current_user and
         (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)) and
       not exists (select from unnest($2::text[]) t where not row_security_active(t::regclass)
         or not has_table_privilege(t,'SELECT') or has_table_privilege(t,'TRUNCATE')
         or not exists(select from pg_policy p where p.polrelid=t::regclass
           and p.polname='workspace_limit' and not p.polpermissive and p.polcmd='*'
           and p.polqual is not null and p.polwithcheck is not null
           and $4::regrole=any(p.polroles) and pg_has_role(current_user,$4::regrole,'USAGE'))
         or (not (t=any($3::text[])) and (has_table_privilege(t,'INSERT, UPDATE, DELETE')
           or has_any_column_privilege(t,'INSERT, UPDATE')))
         or (t=any($3::text[]) and not exists(select from pg_policy p where p.polrelid=t::regclass
           and p.polname='ks_personal_actor' and not p.polpermissive and p.polcmd='*'
           and p.polqual is not null and p.polwithcheck is not null
           and current_user::regrole=any(p.polroles))))
       as safe`,
      [
        role,
        (userId
          ? [...lookupTables[app], ...personalTables[app]]
          : guardedDirectory
            ? [...tables[app], 'spaces']
            : tables[app]
        ).map((t) => app + '.' + t),
        userId ? personalTables[app].map((t) => app + '.' + t) : [],
        app + '_app',
        guardedDirectory,
      ],
    );
    if (check.rows[0]?.safe !== true) throw new Error('Unsafe workspace reader');
    await client.query('select set_config($1,$2,true)', [app + '.org_id', orgId]);
    const actor = guardedDirectory ? directoryActor : userId;
    if (actor) await client.query('select set_config($1,$2,true)', [app + '.actor_id', actor]);
    const result = await activeWorkspace.run(true, () => read(client));
    await client.query('commit');
    discard = false;
    return result;
  } finally {
    if (discard) await client.query('rollback').catch(() => undefined);
    client.release(discard);
  }
}
