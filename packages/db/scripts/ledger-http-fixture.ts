import { ok } from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { isUuid } from '../src/programs/executor';
import type { DemoLogin } from './role-http-fixture';

// Called only inside the guarded CI clone transaction. Five roles come from
// Ledger's stock demo seed. The sixth (admin) is synthetic and uses an otherwise
// unassigned Kitstak member so the original five assignments stay unchanged.
const accounts = [
  ['admin', 'owner'],
  ['finance', 'bookkeeper'],
  ['manager', 'approver'],
  ['viewer', 'viewer'],
  ['operator', 'submitter'],
  ['extraOperator', 'admin'],
] as const;

export async function ledgerRecords(c: PoolClient, maya: string, demoLogin: DemoLogin) {
  for (const [account, role] of accounts) {
    const user = await demoLogin(c, maya, account, 'ledger-' + role);
    if (role === 'admin') {
      const added = await c.query(
        `insert into ledger.member_roles(org_id,user_id,role)
        select o.id,m.user_id,'admin' from core.organization o
        join core.member m on m.organization_id=o.id
        where o.slug='kitstak' and m.user_id=$1 and m.role='member'
        and not exists(select from ledger.member_roles r where r.org_id=o.id and r.user_id=m.user_id)`,
        [user],
      );
      ok(added.rowCount === 1, 'Expected an unassigned Ledger demo member');
    }
    const verified = await c.query(
      `select 1 from ledger.member_roles r
      join core.organization o on o.id=r.org_id and o.slug='kitstak'
      where r.user_id=$1 and r.role=$2 and not r.can_approve_bills and not r.sees_balances`,
      [user, role],
    );
    ok(verified.rowCount === 1, 'Unexpected Ledger demo role or switches');
  }

  // Both copies must probe the same absent records. Prove absence before login.
  const missingInvoiceId = 'de000000-0000-4000-8000-000000000001';
  const missingExpenseId = 'de000000-0000-4000-8000-000000000002';
  const missingAttachmentId = 'de000000-0000-4000-8000-000000000003';
  const missingImportBatchId = 'de000000-0000-4000-8000-000000000004';
  const missingCustomerId = 'de000000-0000-4000-8000-000000000005';
  const missingEstimateId = 'de000000-0000-4000-8000-000000000006';
  const missingVendorId = 'de000000-0000-4000-8000-000000000007';
  const result = await c.query<{ id: string }>(
    `select i.id from ledger.invoices i
    join core.organization o on o.id=i.org_id and o.slug='kitstak'
    where i.kind='invoice' and i.status='sent' and i.deleted_at is null
      and not exists(select from ledger.invoices where id=$1)
      and not exists(select from ledger.expenses where id=$2)
      and not exists(select from core.document_files where id=$3)
      and not exists(select from ledger.import_batches where id=$4)
      and not exists(select from core.customers where id=$5)
      and not exists(select from ledger.estimates where id=$6)
      and not exists(select from core.vendors where id=$7)
    order by i.id limit 1`,
    [
      missingInvoiceId,
      missingExpenseId,
      missingAttachmentId,
      missingImportBatchId,
      missingCustomerId,
      missingEstimateId,
      missingVendorId,
    ],
  );
  const invoiceId = result.rows[0]?.id;
  ok(isUuid(invoiceId), 'Unexpected Ledger HTTP comparison records');
  return {
    invoiceId,
    missingInvoiceId,
    missingExpenseId,
    missingAttachmentId,
    missingImportBatchId,
    missingCustomerId,
    missingEstimateId,
    missingVendorId,
  };
}
