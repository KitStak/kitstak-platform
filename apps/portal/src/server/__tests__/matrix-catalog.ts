/** Shared masters and searchable extensions belonging only to the disposable T-07 organization. */
import { randomUUID } from 'node:crypto';
import { createCustomer, createVendor, saveWarehouseItem } from '@kitstak/db/master-data';
import { wmsTable } from '@kitstak/db/wms-tenants';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { MATRIX_SLUG, matrixOrgMetadata, matrixOwnerEmail, type MatrixOrg } from '@kitstak/config-matrix';

export const CATALOG_QUERY = 'Zqxnav';
export type Catalog = Awaited<ReturnType<typeof seedCatalog>>;

export async function seedCatalog(pool: pg.Pool, org: MatrixOrg) {
  const { orgId, userId, warehouseSchema } = org;
  if (
    !warehouseSchema ||
    warehouseSchema !== 'wms_' + orgId.replaceAll('-', '') ||
    !MATRIX_SLUG.test(org.slug) ||
    !org.slug.startsWith('matrix-portal-')
  )
    throw Error('Expected a Portal matrix fixture');
  return drizzle(pool).transaction(async (tx) => {
    // Keep fixture writes bound to the same generated owner and marker as setupMatrixOwner.
    const owner = await tx.execute(sql`select 1 from core.member m
      join core.organization o on o.id=m.organization_id join core."user" u on u.id=m.user_id
      where o.id=${orgId}::uuid and m.user_id=${userId}::uuid and m.role='owner'
      and o.slug=${org.slug} and o.metadata=${matrixOrgMetadata()} and u.email=${matrixOwnerEmail(org.slug)}
      for share of m`);
    if (owner.rowCount !== 1) throw Error('Expected a disposable matrix owner');
    const customer = await createCustomer(tx, orgId, userId, {
      name: 'Zqxnav customer',
      code: 'ZXQ',
      phone: null,
      contactEmail: null,
      contactName: null,
    });
    const vendor = await createVendor(tx, orgId, userId, {
      name: 'Zqxnav vendor',
      kinds: ['temp_agency', 'supplier'],
      email: null,
      address: null,
      notes: null,
      phone: null,
    });
    const product = await saveWarehouseItem(tx, orgId, customer, null, {
      sku: 'SKU1',
      name: 'Zqxnav product',
      barcode: null,
      uom: 'Each',
      isKit: false,
      status: 'Active',
      category: null,
    });
    if (!product) throw Error('Product fixture was not saved');
    const crew = randomUUID(),
      projects = randomUUID(),
      pulse = randomUUID(),
      crm = randomUUID();
    const productRow = randomUUID();
    const unassigned = randomUUID();
    const scoped = randomUUID();
    const site = randomUUID();
    const outsideCrew = randomUUID();
    const outsideCustomer = await createCustomer(tx, orgId, userId, {
      name: 'Other client',
      code: 'YZX',
      phone: null,
      contactName: null,
      contactEmail: null,
    });
    const outsideProduct = randomUUID();
    await tx.execute(sql`insert into core."user"(id,name,email,email_verified,created_at,updated_at)
 values (${unassigned},'Unassigned member',${unassigned + '@example.test'},true,now(),now()),
 (${scoped},'Scoped member',${scoped + '@example.test'},true,now(),now())`);
    await tx.execute(
      sql`insert into core.member(organization_id,user_id,role,created_at) values(${orgId},${unassigned},'warehouse',now()),(${orgId},${scoped},'warehouse',now())`,
    );
    // Core search requires at least one warehouse accessible to this owner.
    await tx.execute(sql`insert into ${wmsTable(warehouseSchema, 'warehouses')}(id,code,name,address_line,city,state,created_at,updated_at)
 values ('plant','PLT','Plant','1 Test Way','Test','CA',now(),now())`);
    // Deliberately stale warehouse name. Searching the canonical customer must still find its extension.
    await tx.execute(sql`insert into ${wmsTable(warehouseSchema, 'clients')}(id,code,name,contact_name,contact_email,phone,billing_plan,status,created_at,updated_at)
 values (${customer},'ZXQ','Former name','','','','standard','active',now(),now()),
 (${outsideCustomer},'YZX','Other client','','','','standard','active',now(),now())`);
    await tx.execute(sql`insert into ${wmsTable(warehouseSchema, 'products')}(id,client_id,core_item_id,name,sku,barcode,status,category,price,height_in,width_in,length_in,weight_oz,created_at,updated_at)
 values (${productRow},${customer},${product},'Zqxnav product','SKU1','1001','active','test',1,1,1,1,1,now(),now()),
 (${outsideProduct},${outsideCustomer},null,'Zqxnav private product','SKU2','1002','active','test',1,1,1,1,1,now(),now())`);
    await tx.execute(sql`with site as (insert into crew.sites(org_id,id,name,code,week_start,timezone) values (${orgId},${site},'Plant','PLT',1,'UTC') returning id)
 insert into crew.people(org_id,id,home_site_id,first_name,last_name,number,kind,agency_vendor_id) select ${orgId},${crew},id,'Zqxnav','Worker','001','temp',${vendor.id} from site`);
    await tx.execute(sql`with site as (insert into crew.sites(org_id,name,code,week_start,timezone) values (${orgId},'Annex','ANX',1,'UTC') returning id)
 insert into crew.people(org_id,id,home_site_id,first_name,last_name,number) select ${orgId},${outsideCrew},id,'Zqxnav','Other','002' from site`);
    // Search as a real member, with exactly one permitted Crew site and WMS client.
    await tx.execute(sql`insert into crew.member_roles(org_id,user_id,role,site_ids)
 values (${orgId},${scoped},'supervisor',array[${site}::uuid])`);
    await tx.execute(sql`insert into ${wmsTable(warehouseSchema, 'user_profiles')}(user_id,legacy_role,all_clients)
 values (${scoped},'admin',false)`);
    await tx.execute(
      sql`insert into ${wmsTable(warehouseSchema, 'user_clients')}(user_id,client_id) values (${scoped},${customer})`,
    );
    await tx.execute(sql`insert into core.member_roles(org_id,user_id,app,template,scopes)
 values (${orgId},${scoped},'crew','crew.supervisor',${JSON.stringify({ site: [site] })}::jsonb),
 (${orgId},${scoped},'wms','wms.admin',${JSON.stringify({ warehouse: ['plant'], client: [customer] })}::jsonb)`);
    await tx.execute(
      sql`insert into pulse.clients(org_id,id,core_customer_id,name,code) values(${orgId},${pulse},${customer},'Zqxnav client','ZXQ')`,
    );
    await tx.execute(
      sql`insert into pm.projects(org_id,id,key,name,position,crm_customer_id) values(${orgId},${projects},'ZXQ','Zqxnav project','1',${customer})`,
    );
    await tx.execute(sql`with workspace as (insert into crm.workspaces(org_id,name,position) values(${orgId},'Business','1') returning id),
 board as (insert into crm.boards(org_id,workspace_id,name,position) select ${orgId},id,'Accounts','1' from workspace returning id),
 g as (insert into crm.groups(org_id,board_id,title,position) select ${orgId},id,'Accounts','1' from board returning board_id,id),
 rec as (insert into crm.items(org_id,id,board_id,group_id,name,position) select ${orgId},${crm},board_id,id,'Zqxnav account','1' from g returning board_id,id)
 insert into crm.customer_links(org_id,board_id,item_id,core_customer_id) select ${orgId},board_id,id,${customer} from rec`);
    return {
      unassigned,
      scoped,
      outsideCrew,
      outsideProduct,
      customer,
      vendor: vendor.id,
      product,
      records: {
        wms: [customer, productRow, outsideProduct],
        ledger: [customer, vendor.id],
        crew: [crew, outsideCrew],
        pulse: [pulse],
        crm: [crm],
        projects: [projects],
      },
    };
  });
}

/** Independent of search. Closing an app hides its records but never severs these identities. */
export async function catalogIntact(pool: pg.Pool, org: MatrixOrg, rows: Catalog) {
  if (!org.warehouseSchema) throw Error('Missing warehouse');
  const { records, customer, vendor, product } = rows;
  const result = await drizzle(pool).execute(sql`
   select c.id from core.customers c
    join core.items i on i.org_id=c.org_id and i.customer_id=c.id and i.id=${product}
    join core.vendors v on v.org_id=c.org_id and v.id=${vendor}
    join crew.people p on p.org_id=v.org_id and p.agency_vendor_id=v.id and p.id=${records.crew[0]}
    join crm.customer_links l on l.org_id=c.org_id and l.core_customer_id=c.id and l.item_id=${records.crm[0]}
    join pulse.clients r on r.org_id=c.org_id and r.core_customer_id=c.id and r.id=${records.pulse[0]}
    join pm.projects j on j.org_id=c.org_id and j.crm_customer_id=c.id and j.id=${records.projects[0]}
    join ${wmsTable(org.warehouseSchema, 'clients')} w on w.id=c.id::text
    join ${wmsTable(org.warehouseSchema, 'products')} a on a.client_id=w.id and a.core_item_id=i.id and a.id=${records.wms[1]}
   where c.org_id=${org.orgId} and c.id=${customer} and c.name='Zqxnav customer'
    and v.name='Zqxnav vendor' and i.name='Zqxnav product' and i.sku=a.sku
    and c.deleted_at is null and i.deleted_at is null and v.deleted_at is null`);
  return result.rowCount === 1;
}
