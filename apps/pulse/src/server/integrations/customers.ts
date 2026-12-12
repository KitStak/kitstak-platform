/**
 * The shared customer registry (`core.customers`), read only. Core owns customers (ADR-025): Pulse
 * keeps its own client row with Pulse fields and points at the shared customer by
 * `core_customer_id`, it never writes `core.*`.
 *
 * Here: the codes the registry holds, so a new Pulse client gets a code no other KitStak customer
 * of the workspace has, archived ones included (ADR-009, fix list F-29). Fail soft like every
 * sibling read: when the registry cannot be read, Pulse only checks its own clients. The one
 * exception is `isLiveSharedCustomer`, which decides whether a client may point at a customer.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import {
  customerCodeHolder,
  suggestCustomerCode,
  type CustomerCodeSuggestion,
  type SuggestOptions,
} from '@kitstak/db/customer-codes';
import { scoped } from '@/server/db/scope';
import { isUuid, type DomainContext } from '@/server/domain/_shared';
import { conflict } from '@/server/errors';
import { siblingDb } from './detect';
import { logSoftFail } from './log';

export interface SharedCodeHolder {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly archived: boolean;
}

/**
 * A code for a new client called `name`, free among the shared customers of the workspace and in
 * `options.alsoTaken` (the codes of live Pulse clients). Null code only when nothing free was found.
 */
export const suggestSharedCode = scoped(async function suggestSharedCode(
  ctx: DomainContext,
  name: string,
  options: SuggestOptions,
): Promise<CustomerCodeSuggestion> {
  try {
    return await suggestCustomerCode(siblingDb, ctx.orgId, name, options);
  } catch (error) {
    logSoftFail(ctx.orgId, 'customers.suggestSharedCode', error);
    return suggestCustomerCode({ execute: async () => ({ rows: [] }) }, ctx.orgId, name, options);
  }
});

/**
 * The shared customer that holds `code` (any case), live first, other than `exceptId` (the customer
 * the client links to). Null when none does, or when the registry cannot be read.
 */
export const sharedCodeHolder = scoped(async function sharedCodeHolder(
  ctx: DomainContext,
  code: string,
  exceptId: string | null = null,
): Promise<SharedCodeHolder | null> {
  try {
    return await customerCodeHolder(siblingDb, ctx.orgId, code, exceptId);
  } catch (error) {
    logSoftFail(ctx.orgId, 'customers.sharedCodeHolder', error);
    return null;
  }
});

/**
 * Every code the registry holds for the workspace, by lower case code, live customers before
 * archived ones. For an import, which checks many codes at once. Empty when the registry cannot be read.
 */
export const sharedCustomerCodes = scoped(async function sharedCustomerCodes(
  ctx: DomainContext,
): Promise<ReadonlyMap<string, SharedCodeHolder>> {
  const byCode = new Map<string, SharedCodeHolder>();
  try {
    const found = await siblingDb.execute(
      sql`SELECT id::text AS id, code, name, deleted_at IS NOT NULL AS archived FROM core.customers
           WHERE org_id = ${ctx.orgId}::uuid ORDER BY (deleted_at IS NOT NULL), id`,
    );
    for (const row of found.rows as unknown as SharedCodeHolder[]) {
      const key = row.code.trim().toLowerCase();
      if (!byCode.has(key)) byCode.set(key, { ...row, archived: Boolean(row.archived) });
    }
  } catch (error) {
    logSoftFail(ctx.orgId, 'customers.sharedCustomerCodes', error);
  }
  return byCode;
});

/**
 * Whether `id` is a live shared customer of this workspace, for a client that is to point at it
 * (fix list F-129: never another workspace's customer, never a deleted one). This read decides a
 * write, so it does not fail soft: when the registry cannot be read it throws, and nothing is saved.
 */
export const isLiveSharedCustomer = scoped(async function isLiveSharedCustomer(
  ctx: DomainContext,
  id: string,
): Promise<boolean> {
  if (!isUuid(id)) return false;
  try {
    const found = await siblingDb.execute(
      sql`SELECT 1 FROM core.customers WHERE org_id = ${ctx.orgId}::uuid AND id = ${id}::uuid AND deleted_at IS NULL`,
    );
    return found.rows.length > 0;
  } catch (error) {
    logSoftFail(ctx.orgId, 'customers.isLiveSharedCustomer', error);
    throw conflict('KitStak customers could not be read. Try again.');
  }
});
