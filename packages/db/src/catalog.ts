import { sql } from 'drizzle-orm';
import { authorizeDirectory, type DirectoryActor } from './shared-directory';
import { type Executor, queryFirst, queryRows } from './programs/executor';

export const catalogKinds = ['service', 'department', 'document'] as const;
export type CatalogKind = (typeof catalogKinds)[number];
type Entry = {
  id: string;
  kind: CatalogKind;
  code: string;
  name: string;
  version: number;
  archived: boolean;
};
type Change = Omit<Entry, 'id'>;
export function listCatalog(db: Executor, actor: DirectoryActor) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return queryRows<Entry>(
      tx,
      sql`select id,kind,code,name,version,archived from core.catalog_entries where org_id=${actor.orgId} order by kind,code`,
    );
  });
}

/** A code is reserved through archive. Serialize first writes as well as retries. */
export function writeCatalog(db: Executor, actor: DirectoryActor, input: Change) {
  const { kind, version, archived } = input;
  const name = input.name.trim(),
    code = input.code.trim().toUpperCase();
  if (
    !catalogKinds.includes(kind) ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    typeof archived !== 'boolean' ||
    !name ||
    name.length > 160 ||
    !/^[A-Z0-9][A-Z0-9_.-]{0,63}$/.test(code)
  )
    throw new Error('Invalid catalog record');
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    const org = actor.orgId;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${'catalog:' + org + ':' + kind + ':' + code},0))`,
    );
    const key = sql`org_id=${org} and kind=${kind} and code=${code}`;
    const prior = await queryFirst<Entry>(
      tx,
      sql`select id,kind,code,name,version,archived from core.catalog_entries where ${key} for update`,
    );
    if (prior && prior.name === name && prior.archived === archived && prior.version === version + 1)
      return prior;
    if ((prior?.version ?? 0) !== version || (!prior && archived))
      throw new Error('Catalog version conflict');
    const row = await queryFirst<Entry>(
      tx,
      prior
        ? sql`update core.catalog_entries set name=${name},archived=${archived},version=version+1 where ${key} and version=${version} returning id,kind,code,name,version,archived`
        : sql`insert into core.catalog_entries(org_id,kind,code,name) values(${org},${kind},${code},${name}) returning id,kind,code,name,version,archived`,
    );
    if (!row) throw new Error('Catalog version conflict');
    await tx.execute(
      sql`insert into core.catalog_history(org_id,entry_id,version,actor_id,name,archived) values(${org},${row.id},${row.version},${actor.userId},${name},${archived})`,
    );
    return row;
  });
}
