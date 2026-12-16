import { and, eq, sql } from 'drizzle-orm';
import { customers as master, wmsTenants } from '@kitstak/db/schema';
import { clients } from '@/server/db/schema';

export { master };

// WMS pins each statement to its warehouse schema. Options and search can therefore
// resolve its owner without creating an organization or accepting an org from input.
// Legacy local rows without a Core identity keep their original display name.
export const customerJoin = (orgId?: string) =>
  and(
    eq(
      master.orgId,
      orgId ??
        sql`(select ${wmsTenants.orgId} from ${wmsTenants} where ${wmsTenants.schemaName} = current_schema())`,
    ),
    sql`${master.id}::text = lower(${clients.id})`,
    sql`${master.deletedAt} is null`,
  );
export const displayName = sql<string>`coalesce(${master.name},${clients.name})`;
