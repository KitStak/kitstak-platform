import { sql } from 'drizzle-orm';
import { crmRead } from './crm-read';
import { queryFirst, type Executor } from './programs/executor';

/**
 * Link a live, top-level CRM account to a live customer in the same workspace.
 * Caller owns authorization and transaction. Serialize competing writers on the
 * account before checking for an existing link. Ledger imports may never replace one.
 * `beforeReplace` gets the customer a replaced link points to, under that lock, and throws to refuse.
 */
export async function linkCrmCustomer(
  tx: Executor,
  input: {
    orgId: string;
    boardId: string;
    itemId: string;
    customerId: string;
    mode: 'create' | 'replace';
    beforeReplace?: (currentCustomerId: string) => void;
  },
): Promise<boolean> {
  const { orgId, boardId, itemId, customerId } = input;
  const pair = await queryFirst(
    tx,
    sql`
  select i.id from crm.items i
  join crm.boards b on b.id=i.board_id and b.org_id=i.org_id
  join core.customers c on c.org_id=i.org_id and c.id=${customerId}::uuid
  where i.id=${itemId}::uuid and i.org_id=${orgId}::uuid and i.board_id=${boardId}::uuid
    and i.parent_item_id is null and i.archived_at is null and i.deleted_at is null
    and b.kind='accounts' and b.deleted_at is null and c.deleted_at is null
  for update of i for share of b,c`,
  );
  if (!pair) return false;
  const scope = sql`org_id=${orgId}::uuid and item_id=${itemId}::uuid`;
  if (input.mode === 'create') {
    if (await queryFirst(tx, sql`select 1 from crm.customer_links where ${scope}`)) return false;
  } else {
    if (input.beforeReplace) {
      const current = await queryFirst<{ id: string }>(
        tx,
        sql`select core_customer_id::text as id from ${crmRead.customer_links(orgId)} l where item_id=${itemId}::uuid`,
      );
      if (current) input.beforeReplace(current.id);
    }
    await tx.execute(sql`delete from crm.customer_links where ${scope}`);
  }
  await tx.execute(sql`insert into crm.customer_links(org_id,board_id,item_id,core_customer_id)
    values(${orgId}::uuid,${boardId}::uuid,${itemId}::uuid,${customerId}::uuid)`);
  return true;
}

/** Serialize idempotent removal with create and replace. Caller checks write permission. */
export async function unlinkCrmCustomer(
  tx: Executor,
  { orgId, boardId, itemId }: { orgId: string; boardId: string; itemId: string },
): Promise<void> {
  const item = await queryFirst(
    tx,
    sql`select id from crm.items where id=${itemId}::uuid and org_id=${orgId}::uuid and board_id=${boardId}::uuid for update`,
  );
  if (item)
    await tx.execute(
      sql`delete from crm.customer_links where org_id=${orgId}::uuid and item_id=${itemId}::uuid`,
    );
}
