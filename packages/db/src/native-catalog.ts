import { authorizeDirectory, type DirectoryActor } from './shared-directory';
import { sql } from 'drizzle-orm';
import { queryRows, queryFirst, type Executor } from './programs/executor';
import type { CatalogKind } from './catalog';
type Reader = Pick<Executor, 'execute'>;
const sources = {
  service: sql`pulse.vas_services`,
  department: sql`crew.people`,
  document: sql`pm.attachments`,
} as const;
/** Read only for records the native domain already authorized. Older installations remain readable. */
export async function nativeCodes(db: Reader, org: string, kind: CatalogKind, ids: string[]) {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const ready = await queryFirst<{ ready: boolean }>(
    db as Executor,
    sql`select to_regclass('core.catalog_bindings') is not null ready`,
  );
  if (!ready?.ready) return out;
  const rows = await queryRows<{ native_id: string; code: string }>(
    db as Executor,
    sql`select native_id,code from core.catalog_bindings where org_id=${org} and kind=${kind} and native_id=any(${'{' + ids.join(',') + '}'}::uuid[])`,
  );
  for (const row of rows) out.set(row.native_id, row.code);
  return out;
}
/** Only inspect IDs already authorized for this manager by the native list. */
export async function nativeExceptions(db: Reader, org: string, kind: CatalogKind, ids: string[]) {
  if (!ids.length) return [];
  const ready = await queryFirst<{ ready: boolean }>(
    db as Executor,
    sql`select to_regclass('core.catalog_bindings') is not null ready`,
  );
  if (!ready?.ready) return null;
  return queryRows<{ id: string; reason: 'unassigned' | 'archived' }>(
    db as Executor,
    sql`
    select n.id, case when c.archived then 'archived' else 'unassigned' end reason
      from ${sources[kind]} n
      left join core.catalog_bindings b on b.org_id=n.org_id and b.native_id=n.id and b.kind=${kind}
      left join core.catalog_entries c on c.org_id=b.org_id and c.kind=b.kind and c.code=b.code
     where n.org_id=${org} and n.deleted_at is null and n.id=any(${'{' + ids.join(',') + '}'}::uuid[])
       and (c.archived or c.code is null) order by n.id`,
  );
}

/** Within an authorized native write transaction. Replacing a link requires the last observed code. */
export async function setNativeCode(
  db: Executor,
  actor: { orgId: string; userId: string },
  kind: CatalogKind,
  id: string,
  next: string | null,
  expected: string | null,
  onChange?: (before: string | null, after: string | null) => Promise<void>,
) {
  const code = next?.trim().toUpperCase() || null;
  if (code && !/^[A-Z0-9][A-Z0-9_.-]{0,63}$/.test(code)) return false;
  const org = actor.orgId;
  const native = await queryFirst(
    db as Executor,
    sql`select id from ${sources[kind]} where org_id=${org} and id=${id} and deleted_at is null for update`,
  );
  if (!native) return false;
  const current = (await nativeCodes(db, org, kind, [id])).get(id) ?? null;
  if (current === code) return true;
  if (current !== expected) return false;
  try {
    await db.transaction(async (tx) => {
      if (current)
        await tx.execute(
          sql`delete from core.catalog_bindings where org_id=${org} and kind=${kind} and native_id=${id} and code=${current}`,
        );
      if (code)
        await tx.execute(
          sql`insert into core.catalog_bindings(org_id,kind,native_id,code,actor_id) values(${org},${kind},${id},${code},${actor.userId})`,
        );
    });
  } catch (error) {
    const pg = error as { code?: string; cause?: { code?: string } };
    const reason = pg.cause?.code ?? pg.code;
    if (reason === '23514' || reason === '23503') return false;
    throw error;
  }
  await onChange?.(current, code);
  return true;
}

/** Aggregate only. The caller checks the native module before requesting this count. */
export async function catalogCoverage(db: Executor, actor: DirectoryActor, kind: CatalogKind) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return queryFirst<{ unassigned: number; archived: number; total: number }>(
      tx,
      sql`
    select count(*)::int total, count(*) filter(where b.native_id is null)::int unassigned,
           count(*) filter(where c.archived)::int archived
      from ${sources[kind]} n
      left join core.catalog_bindings b on b.org_id=n.org_id and b.native_id=n.id and b.kind=${kind}
      left join core.catalog_entries c on c.org_id=b.org_id and c.kind=b.kind and c.code=b.code
     where n.org_id=${actor.orgId} and n.deleted_at is null`,
    );
  });
}
