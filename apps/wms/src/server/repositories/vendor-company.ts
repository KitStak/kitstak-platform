import { sql } from 'drizzle-orm';
import { hasVendorDirectory, supplierName } from '@kitstak/db/master-data';
import { warehouseOrgId } from '@/server/auth/credentials';
import type { AppDb } from '@/server/api/db';
import { vendors as v } from '@/server/db/schema';

/** Shared by the vendor grid, detail view and pickers. Display names stay local. */
export async function companyName(db: AppDb) {
  if (!(await hasVendorDirectory(db))) return sql<string>`${v.vendorName}`;
  return supplierName(await warehouseOrgId(db), sql`"vendors"."id"`, sql`${v.vendorName}`);
}
