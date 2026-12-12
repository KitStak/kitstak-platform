/**
 * The code suggested for a new customer (fix list F-29): made from the name the same way in every
 * KitStak app (`@kitstak/db/customer-codes`), and free among the workspace's customers in
 * `core.customers`, archived ones included, since a deleted customer's code stays reserved
 * (ADR-009). The person can change it; saving still checks the code (customers.ts).
 */
import 'server-only';
import { suggestCustomerCode } from '@kitstak/db/customer-codes';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { requireRight } from './access';
import type { DomainContext } from './_shared';

export const suggestNewCustomerCode = scoped(async function suggestNewCustomerCode(
  ctx: DomainContext,
  name: string,
): Promise<{ code: string }> {
  await requireRight(ctx, 'invoice:write');
  if (!name.trim()) return { code: '' };
  const suggestion = await suggestCustomerCode(db, ctx.orgId, name.slice(0, 200));
  return { code: suggestion.code ?? '' };
});
