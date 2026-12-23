import { coreAccess } from './member-roles';
import { sql } from 'drizzle-orm';
import { suggestCustomerCode } from './customer-codes';
import { createCustomer } from './master-data';
import { queryFirst, queryRows, type Executor } from './programs/executor';

export type DirectoryActor = { orgId: string; userId: string };
export type DirectoryOwner = { kind: 'customer' | 'vendor' | 'facility'; id: string };
type Contact = { kind: 'contact'; name: string; email?: string; phone?: string };
type Address = {
  kind: 'address';
  purpose: 'billing' | 'shipping' | 'remittance' | 'site';
  line1: string;
  line2?: string;
  locality: string;
  region?: string;
  postalCode?: string;
  country: string;
};
export type DirectoryChange = {
  sourceKey: string;
  version: number;
  archive: boolean;
  owner: DirectoryOwner;
} & (Contact | Address);
type Head = { id: string; version: number };

// Recheck active membership in the transaction, including for calls outside Portal.
export async function authorizeDirectory(tx: Executor, actor: DirectoryActor) {
  const member = await queryFirst<{ role: string }>(
    tx,
    sql`select role from core.member where organization_id=${actor.orgId} and user_id=${actor.userId}
      and lower(role) !~ '(^|,)[[:space:]]*deactivated:' for share`,
  );
  if (
    !member ||
    !(
      await coreAccess(
        tx,
        actor.orgId,
        actor.userId,
        member.role.split(',').map((r) => r.trim()),
      )
    ).can('core.org.update')
  )
    throw new Error('Directory access denied');
}

/** A database whose transactions can run the Core customer writer (any Drizzle Postgres handle). */
export interface CustomerDatabase {
  transaction<T>(fn: (tx: Executor & Parameters<typeof createCustomer>[0]) => Promise<T>): Promise<T>;
}
export type NewSharedCustomer = { name: string; contactName?: string; email?: string; phone?: string };

/**
 * Core customer creation (FB-03): the one way to add a customer when no app that keeps customers
 * is there to do it. The same guard as the rest of the directory, the Core writer for the row and
 * a code no live or archived customer of the organization holds. A live customer with the same
 * name is refused, so a second submit of the form adds nothing.
 */
export async function addSharedCustomer(
  db: CustomerDatabase,
  actor: DirectoryActor,
  input: NewSharedCustomer,
): Promise<{ id: string; code: string }> {
  const clean = (value: string | undefined, max: number) => {
    const text = (value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length > max) throw new Error('Invalid customer');
    return text || null;
  };
  const name = clean(input.name, 200);
  const contactName = clean(input.contactName, 200);
  const contactEmail = clean(input.email, 320);
  const phone = clean(input.phone, 50);
  if (!name || (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)))
    throw new Error('Invalid customer');
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    const org = actor.orgId;
    // One customer at a time per organization, so two submits cannot take the same name or code.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${org + ':customer'},0))`);
    const taken = await queryFirst(
      tx,
      sql`select 1 from core.customers where org_id=${org} and deleted_at is null
        and lower(btrim(name))=lower(${name})`,
    );
    if (taken) throw new Error('Customer name in use');
    const { code } = await suggestCustomerCode(tx, org, name);
    if (!code) throw new Error('No customer code free');
    const id = await createCustomer(tx, org, actor.userId, { code, name, phone, contactEmail, contactName });
    return { id, code };
  });
}

async function checkOwner(tx: Executor, org: string, o: DirectoryOwner) {
  const key = sql`org_id=${org} and id=${o.id} and deleted_at is null`;
  const live = await queryFirst(
    tx,
    o.kind === 'customer'
      ? sql`select 1 from core.customers where ${key} for share`
      : o.kind === 'vendor'
        ? sql`select 1 from core.vendors where ${key} and archived_at is null for share`
        : sql`select 1 from core.facilities where ${key} for share`,
  );
  if (!live) throw new Error('Inactive directory owner');
}

export async function saveSharedEntry(
  db: Executor,
  actor: DirectoryActor,
  input: DirectoryChange,
): Promise<Head> {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    const org = actor.orgId,
      o = input.owner;
    await checkOwner(tx, org, o);
    const customer = o.kind === 'customer' ? o.id : null,
      vendor = o.kind === 'vendor' ? o.id : null,
      facility = o.kind === 'facility' ? o.id : null;
    const scope = sql`org_id=${org} and source_key=${input.sourceKey} and version=${input.version} and archived_at is null`;
    const archive = input.archive ? sql`now()` : sql`null`;
    if (input.version === 0 && input.archive) throw new Error('Invalid archive');
    // Serialize retries of the same submitted form. Only an exact replay of
    // the current version by the same actor can reuse an earlier success.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${org + ':' + input.sourceKey.toLowerCase()},0))`,
    );
    const previous = await queryFirst<Head>(
      tx,
      sql`
    select coalesce(h.contact_id,h.address_id) id,h.version from core.directory_history h
    left join core.contacts c on c.org_id=h.org_id and c.id=h.contact_id and c.version=h.version
    left join core.addresses a on a.org_id=h.org_id and a.id=h.address_id and a.version=h.version
    where h.org_id=${org} and h.actor_id=${actor.userId} and h.version=${input.version + 1}
    and coalesce(c.source_key,a.source_key)=${input.sourceKey} and h.snapshot=${JSON.stringify(input)}::jsonb`,
    );
    if (previous) return previous;
    let head: Head | undefined;
    if (input.kind === 'contact') {
      if (facility) throw new Error('Select a customer or vendor');
      head = await queryFirst<Head>(
        tx,
        input.version === 0
          ? sql`
 insert into core.contacts(org_id,source_key,display_name) values(${org},${input.sourceKey},${input.name}) returning id,version`
          : sql`
 update core.contacts c set display_name=${input.name},version=version+1,archived_at=${archive}
 where ${scope} and exists(select from core.contact_owners x where x.org_id=c.org_id and x.contact_id=c.id
 and (x.customer_id=${customer} or x.vendor_id=${vendor})) returning id,version`,
      );
      if (!head) throw new Error('Directory entry changed');
      if (!input.version)
        await tx.execute(sql`insert into core.contact_owners(org_id,contact_id,customer_id,vendor_id)
 values(${org},${head.id},${customer},${vendor})`);
      await tx.execute(sql`delete from core.contact_channels where org_id=${org} and contact_id=${head.id}`);
      for (const kind of ['email', 'phone'] as const)
        if (input[kind] && !input.archive)
          await tx.execute(
            sql`insert into core.contact_channels(org_id,contact_id,kind,value) values(${org},${head.id},${kind},${input[kind]})`,
          );
    } else {
      const fields = sql`(${input.line1},${input.line2 ?? null},${input.locality},${input.region ?? null},${input.postalCode ?? null},${input.country})`;
      head = await queryFirst<Head>(
        tx,
        input.version === 0
          ? sql`
 insert into core.addresses(org_id,source_key,customer_id,vendor_id,facility_id,purpose,line1,line2,locality,region,postal_code,country)
 values(${org},${input.sourceKey},${customer},${vendor},${facility},${input.purpose},${input.line1},${input.line2 ?? null},${input.locality},${input.region ?? null},${input.postalCode ?? null},${input.country})
 returning id,version`
          : sql`update core.addresses set (line1,line2,locality,region,postal_code,country)=${fields},
 version=version+1,archived_at=${archive} where ${scope} and purpose=${input.purpose}
 and (customer_id=${customer} or vendor_id=${vendor} or facility_id=${facility}) returning id,version`,
      );
      if (!head) throw new Error('Directory entry changed');
    }
    await tx.execute(sql`insert into core.directory_history(org_id,contact_id,address_id,actor_id,version,snapshot)
 values(${org},${input.kind === 'contact' ? head.id : null},${input.kind === 'address' ? head.id : null},${actor.userId},${head.version},${JSON.stringify(input)}::jsonb)`);
    return head;
  });
}

export async function sharedDirectory(db: Executor, actor: DirectoryActor) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    const org = actor.orgId;
    const owners = await queryRows<DirectoryOwner & { name: string }>(
      tx,
      sql`
 select 'customer' kind,id,name from core.customers where org_id=${org} and deleted_at is null
 union all select 'vendor',id,name from core.vendors where org_id=${org} and deleted_at is null and archived_at is null
 union all select 'facility',id,name from core.facilities where org_id=${org} and deleted_at is null order by name`,
    );
    const entries = await queryRows<{ snapshot: DirectoryChange; version: number }>(
      tx,
      sql`
 select h.snapshot,h.version from core.directory_history h
 left join core.contacts c on c.org_id=h.org_id and c.id=h.contact_id and c.version=h.version
 left join core.addresses a on a.org_id=h.org_id and a.id=h.address_id and a.version=h.version
 where h.org_id=${org} and (c.id is not null or a.id is not null)
 and c.archived_at is null and a.archived_at is null order by h.recorded_at desc`,
    );
    return {
      owners,
      entries: entries.filter((e) =>
        owners.some((o) => o.kind === e.snapshot.owner.kind && o.id === e.snapshot.owner.id),
      ),
    };
  });
}
