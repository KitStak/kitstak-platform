/**
 * Core owns shared identities. Apps validate permissions and their extensions first,
 * then pass their existing transaction so either both writes commit or neither does.
 * Contacts and addresses use shared-directory. The database adapters for employees
 * and facilities run inside core.reconcile_identities (see ENTITY_REGISTRY.md).
 */
import { and, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { customers, type Customer } from './schema/core/customers';
import { items, type Item } from './schema/core/items';
import { vendors, type Vendor, type VendorKind } from './schema/core/vendors';
import { queryRows, type Executor } from './programs/executor';

type Writer = Pick<PgDatabase<PgQueryResultHKT>, 'insert' | 'update'>;
type CustomerIdentity = Pick<Customer, 'code' | 'name' | 'phone' | 'contactEmail' | 'contactName'>;
type WarehouseCustomer = CustomerIdentity &
  Pick<
    Customer,
    'officialName' | 'currency' | 'billingPlan' | 'taxId' | 'status' | 'settings' | 'customFields'
  >;

export async function createCustomer(
  tx: Writer,
  orgId: string,
  actor: string | null,
  input: CustomerIdentity,
) {
  const [row] = await tx
    .insert(customers)
    .values({
      orgId,
      code: input.code,
      name: input.name,
      phone: input.phone,
      contactEmail: input.contactEmail,
      contactName: input.contactName,
      createdBy: actor,
      updatedBy: actor,
    })
    .returning({ id: customers.id });
  return row!.id;
}

export async function editCustomer(
  tx: Writer,
  orgId: string,
  id: string,
  actor: string | null,
  input: Pick<CustomerIdentity, 'name' | 'phone'>,
) {
  const [row] = await tx
    .update(customers)
    .set({
      name: input.name,
      phone: input.phone,
      updatedBy: actor,
      version: sql`${customers.version}+1`,
    })
    .where(and(eq(customers.orgId, orgId), eq(customers.id, id), isNull(customers.deletedAt)))
    .returning({ id: customers.id });
  if (!row) throw new Error('Customer is unavailable');
}

/** A warehouse extension cannot reclaim another customer's ID or change a reserved code.
 * A status or settings edit must not revert a name or phone edited through Ledger.
 */
export async function saveWarehouseCustomer(
  tx: Writer,
  orgId: string,
  id: string,
  input: WarehouseCustomer,
  previous?: Pick<Customer, 'name' | 'phone'>,
) {
  const {
    code,
    name,
    phone,
    officialName,
    currency,
    billingPlan,
    taxId,
    status,
    settings,
    customFields,
    contactEmail,
    contactName,
  } = input;
  const fields = {
    officialName,
    currency,
    billingPlan,
    taxId,
    status,
    settings,
    customFields,
    contactEmail,
    contactName,
  };
  // Either unique key can race with enrollment in another app. Do not abort the
  // caller's transaction on a code collision or update the other code holder.
  const [created] = await tx
    .insert(customers)
    .values({ orgId, id, code, name, phone, ...fields })
    .onConflictDoNothing()
    .returning({ id: customers.id });
  if (created) return true;
  const [saved] = await tx
    .update(customers)
    .set({
      ...fields,
      name: previous?.name === name ? undefined : name,
      phone: previous?.phone === phone ? undefined : phone,
      updatedAt: new Date(),
      version: sql`${customers.version}+1`,
    })
    .where(
      and(
        eq(customers.id, id),
        eq(customers.orgId, orgId),
        eq(customers.code, code),
        isNull(customers.deletedAt),
      ),
    )
    .returning({ id: customers.id });
  return !!saved;
}

export async function archiveCustomer(tx: Writer, orgId: string, customer: Pick<Customer, 'id' | 'code'>) {
  const [row] = await tx
    .update(customers)
    .set({ deletedAt: new Date(), version: sql`${customers.version}+1` })
    .where(
      and(
        eq(customers.orgId, orgId),
        eq(customers.id, customer.id),
        eq(customers.code, customer.code),
        isNull(customers.deletedAt),
      ),
    )
    .returning({ id: customers.id });
  return !!row;
}

export async function restoreCustomer(
  tx: Writer,
  orgId: string,
  archived: Pick<Customer, 'id' | 'code' | 'version'>,
) {
  const [row] = await tx
    .update(customers)
    .set({ deletedAt: null, version: sql`${customers.version}+1` })
    .where(
      and(
        eq(customers.orgId, orgId),
        eq(customers.id, archived.id),
        eq(customers.code, archived.code),
        eq(customers.version, archived.version),
        isNotNull(customers.deletedAt),
      ),
    )
    .returning({ id: customers.id });
  return !!row;
}

type ProductIdentity = Pick<Item, 'sku' | 'name' | 'barcode' | 'uom' | 'isKit' | 'status' | 'category'>;
export async function saveWarehouseItem(
  tx: Writer,
  orgId: string,
  customerId: string,
  id: string | null,
  input: ProductIdentity,
) {
  const { sku, name, barcode, uom, isKit, status, category } = input;
  const fields = { sku, name, barcode, uom, isKit, status, category };
  const set = { ...fields, deletedAt: null, updatedAt: new Date(), version: sql`${items.version}+1` };
  // Only a new extension may obtain a canonical ID by exact customer SKU.
  const query = id
    ? tx
        .update(items)
        .set(set)
        .where(and(eq(items.orgId, orgId), eq(items.customerId, customerId), eq(items.id, id)))
        .returning({ id: items.id })
    : tx
        .insert(items)
        .values({ orgId, customerId, ...fields })
        .onConflictDoUpdate({
          target: [items.orgId, items.customerId, items.sku],
          set,
        })
        .returning({ id: items.id });
  const [saved] = await query;
  return saved?.id;
}

export async function archiveWarehouseItem(tx: Writer, orgId: string, customerId: string, id: string) {
  const [saved] = await tx
    .update(items)
    .set({ deletedAt: new Date(), version: sql`${items.version}+1` })
    .where(and(eq(items.orgId, orgId), eq(items.customerId, customerId), eq(items.id, id)))
    .returning({ id: items.id });
  return !!saved;
}

type VendorFields = Pick<Vendor, 'name' | 'phone' | 'email' | 'address' | 'notes'> & {
  kinds: readonly VendorKind[];
};
export async function createVendor(tx: Writer, orgId: string, actor: string | null, input: VendorFields) {
  const { name, phone, email, address, notes, kinds } = input;
  const [vendor] = await tx
    .insert(vendors)
    .values({
      orgId,
      name,
      phone,
      email,
      address,
      notes,
      kinds: [...kinds],
      createdBy: actor,
      updatedBy: actor,
    })
    .returning();
  return vendor!;
}

export async function editVendor(
  tx: Writer,
  orgId: string,
  id: string,
  actor: string | null,
  input: Partial<VendorFields>,
) {
  const { name, phone, email, address, notes, kinds } = input;
  const [row] = await tx
    .update(vendors)
    .set({
      name,
      phone,
      email,
      address,
      notes,
      kinds: kinds ? [...kinds] : undefined,
      updatedBy: actor,
      version: sql`${vendors.version}+1`,
    })
    .where(and(eq(vendors.orgId, orgId), eq(vendors.id, id), isNull(vendors.deletedAt)))
    .returning();
  if (!row) throw new Error('Vendor is unavailable');
  return row;
}

export async function setVendorArchived(
  tx: Writer,
  orgId: string,
  id: string,
  actor: string | null,
  archived: boolean,
) {
  const [row] = await tx
    .update(vendors)
    .set({
      archivedAt: archived ? new Date() : null,
      updatedBy: actor,
      version: sql`${vendors.version}+1`,
    })
    .where(and(eq(vendors.orgId, orgId), eq(vendors.id, id), isNull(vendors.deletedAt)))
    .returning({ id: vendors.id });
  if (!row) throw new Error('Vendor is unavailable');
}

export async function setVendorAccountingRef(
  tx: Executor,
  orgId: string,
  id: string,
  remoteId: string | null,
) {
  const value =
    remoteId === null
      ? sql`external_refs - 'qbo_vendor_id'`
      : sql`external_refs || jsonb_build_object('qbo_vendor_id',${remoteId}::text)`;
  await tx.execute(sql`update core.vendors set external_refs=${value}, updated_at=now()
      where org_id=${orgId}::uuid and id=${id}::uuid and deleted_at is null`);
}

/** Dev provisioning never reclaims a reserved code, including an archived one. */
export async function seedCustomer(
  tx: Writer,
  orgId: string,
  customer: Pick<CustomerIdentity, 'code' | 'name' | 'phone'>,
) {
  const { code, name, phone } = customer;
  const result = await tx
    .insert(customers)
    .values({ orgId, code, name, phone })
    .onConflictDoNothing()
    .returning({ id: customers.id });
  return result.length;
}

/** Only a Ledger sample creation event proves ownership. A matching name or code alone
 * must never let demo cleanup hide a real vendor or reactivate an archived WMS client.
 */
export async function archiveSampleCustomer(tx: Executor, orgId: string, id: string) {
  await tx.execute(sql`update core.customers c set deleted_at=now(),version=version+1,updated_at=now()
    where c.org_id=${orgId}::uuid and c.id=${id}::uuid and c.deleted_at is null
      and exists(select 1 from ledger.activity a where a.org_id=c.org_id and a.entity_id=c.id
        and a.verb='customer.created' and a.meta @> '{"sample":true}'::jsonb)
      and not exists(select 1 from ledger.invoices i where i.org_id=c.org_id and i.customer_id=c.id)
      and not exists(select 1 from ledger.payments p where p.org_id=c.org_id and p.customer_id=c.id)`);
}
export async function archiveSampleVendor(tx: Executor, orgId: string, id: string) {
  await tx.execute(sql`update core.vendors v set deleted_at=now(),version=version+1,updated_at=now()
    where v.org_id=${orgId}::uuid and v.id=${id}::uuid and v.deleted_at is null
      and exists(select 1 from ledger.activity a where a.org_id=v.org_id and a.entity_id=v.id
        and a.verb='vendor.created' and a.meta @> '{"sample":true}'::jsonb)
      and not ('temp_agency'=any(v.kinds))
      and not exists(select 1 from ledger.bills b where b.org_id=v.org_id and b.vendor_id=v.id)`);
}

/** Crew fixture cleanup. Never hide an active company, including a Ledger supplier. */
export async function archiveUnusedAgencies(
  tx: Executor,
  orgId: string,
  legacyNames: readonly string[],
  checkBills: boolean,
) {
  if (!legacyNames.length) return 0;
  const noBills = checkBills
    ? sql`and not exists (select 1 from ledger.bills b where b.org_id = v.org_id and b.vendor_id = v.id)`
    : sql``;
  const names = sql.join(
    legacyNames.map((name) => sql`${name}`),
    sql`, `,
  );
  const archived = await queryRows<{ id: string }>(
    tx,
    sql`update core.vendors v set archived_at = now(), version=version+1, updated_at = now()
         where v.org_id = ${orgId} and v.archived_at is null and v.deleted_at is null
           and v.name in (${names}) and v.kinds = array['temp_agency']::text[]
           and not exists (select 1 from crew.people p where p.org_id = v.org_id and p.agency_vendor_id = v.id)
           and not exists (select 1 from crew.agency_links l where l.org_id = v.org_id and l.vendor_id = v.id)
           ${noBills}
        returning v.id::text as id`,
  );
  return archived.length;
}

/** A standalone WMS fixture can predate the Core identity tables. Connection, grant and
 * schema errors are never treated as permission to write a separate production master. */
export async function hasVendorDirectory(tx: Pick<Executor, 'execute'>) {
  const [row] = await queryRows<{ available: boolean }>(
    tx,
    sql`select to_regclass('core.entity_sources') is not null as available`,
  );
  if (!row?.available && process.env.NODE_ENV === 'production')
    throw new Error('Core vendor directory is unavailable');
  return row?.available === true;
}

/** Read a single vendor identity after the caller checks the extension's client scope.
 * On an edit, hold both the mapping and the shared vendor until the transaction ends. */
export async function warehouseVendorIdentity(
  tx: Pick<Executor, 'execute'>,
  orgId: string,
  id: string,
  lock: boolean,
) {
  const [row] = await queryRows<{ id: string; version: number; name: string }>(
    tx,
    sql`SELECT m.id, m.version, m.name FROM core.entity_sources e
        JOIN core.vendors m ON m.org_id=e.org_id AND m.id=e.vendor_id
        WHERE e.org_id=${orgId}::uuid
          AND e.source='wms.vendors' AND e.source_id=${id}
        ${lock ? sql`FOR UPDATE OF e, m` : sql``}`,
  );
  return row;
}

/** Authoritative company name for a scoped warehouse vendor. Only the extension nickname
 * is local. Source IDs are warehouse-local; always check organization on both sides. */
export function supplierName(orgId: string, sourceId: SQL, localName: SQL) {
  return sql<string>`coalesce((select m.name from core.entity_sources e join core.vendors m
   on m.org_id=e.org_id and m.id=e.vendor_id where e.org_id=${orgId}::uuid
   and e.source='wms.vendors' and e.source_id=${sourceId}),${localName})`;
}

/** Enroll only a newly allocated WMS UUID, never an inferred match. A name conflict
 * requires explicit review. The app rolls back the new warehouse row on refusal. */
export async function enrollWarehouseVendor(
  tx: Pick<Executor, 'execute'>,
  orgId: string,
  id: string,
  name: string,
) {
  const result = await queryRows(
    tx,
    sql`with made as (
  insert into core.vendors(org_id,id,name,kinds,external_refs)
  select ${orgId}::uuid,${id}::uuid,btrim(${name}),array['supplier']::text[],jsonb_build_object('wms_vendor_id',${id}::text)
  where btrim(${name})<>'' and not exists(select from core.vendors where org_id=${orgId}::uuid
     and (lower(btrim(name))=lower(btrim(${name})) or external_refs->>'wms_vendor_id'=${id}))
  on conflict do nothing returning org_id,id
 ) insert into core.entity_sources(org_id,source,source_id,vendor_id)
 select org_id,'wms.vendors',id::text,id from made returning vendor_id`,
  );
  return result.length === 1;
}

/** A WMS-only supplier may change its own name. A reviewed alias to an existing
 * company or a multi-purpose vendor must be edited by a vendor administrator. */
export async function renameWarehouseVendor(
  tx: Pick<Executor, 'execute'>,
  orgId: string,
  id: string,
  previous: string,
  name: string,
) {
  const [linked] = await queryRows<{ id: string }>(
    tx,
    sql`select vendor_id as id from core.entity_sources
   where org_id=${orgId}::uuid and source='wms.vendors' and source_id=${id} for update`,
  );
  if (!linked) return enrollWarehouseVendor(tx, orgId, id, name);
  const saved = await queryRows(
    tx,
    sql`update core.vendors m set name=btrim(${name}),version=version+1,updated_at=now()
    where m.org_id=${orgId}::uuid and m.id=${linked.id}::uuid and m.name=${previous}
      and m.external_refs->>'wms_vendor_id'=${id} and m.kinds=array['supplier']::text[]
      and m.archived_at is null and m.deleted_at is null and btrim(${name})<>''
      and not exists(select from core.vendors other where other.org_id=m.org_id and other.id<>m.id
        and lower(btrim(other.name))=lower(btrim(${name}))) returning m.id`,
  );
  return saved.length === 1;
}
