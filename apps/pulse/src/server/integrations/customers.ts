/**
 * The shared customer registry (`core.customers`), read only. Core owns customers (ADR-025): Pulse
 * keeps its own client row with Pulse fields and points at the shared customer by
 * `core_customer_id`, it never writes `core.*`.
 *
 * Here (fix list F-29): the live customers a new Pulse client can link to, so Pulse never makes a
 * second, unlinked copy of a customer the workspace already has; and the codes the registry holds,
 * so a new client gets a code no other KitStak customer of the workspace has, archived ones
 * included (ADR-009). Reads for a form fail soft: when the registry cannot be read, Pulse only
 * checks its own clients. The reads that decide a link or a write throw instead, since those must
 * be checked (`getSharedCustomer`, `sharedCustomersNamed`, `isLiveSharedCustomer`, F-129).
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
import { rows, type DomainContext } from '@/server/domain/_shared';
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
    return registryUnreadable(ctx, 'customers.sharedCustomerCodes', error);
  }
  return byCode;
});

/** A live shared customer of the workspace, as the New client form shows it. */
export interface SharedCustomer {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly contactName: string | null;
  readonly contactEmail: string | null;
  readonly phone: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARED_LIMIT = 200;

interface SharedRow {
  id: string;
  code: string;
  name: string;
  contact_name: string | null;
  contact_email: string | null;
  phone: string | null;
}
const toShared = (row: SharedRow): SharedCustomer => ({
  id: row.id,
  code: row.code,
  name: row.name,
  contactName: row.contact_name,
  contactEmail: row.contact_email,
  phone: row.phone,
});
const SHARED_COLUMNS = sql`id::text AS id, code, name, contact_name, contact_email, phone`;

/**
 * Live shared customers of the workspace, by name, at most 200. `q` matches the name or the start of
 * the code. Empty when the registry cannot be read.
 */
export const listSharedCustomers = scoped(async function listSharedCustomers(
  ctx: DomainContext,
  q: string | null = null,
): Promise<SharedCustomer[]> {
  const text = q?.trim().toLowerCase() ?? '';
  try {
    const found = await rows<SharedRow>(
      siblingDb,
      sql`SELECT ${SHARED_COLUMNS} FROM core.customers
           WHERE org_id = ${ctx.orgId}::uuid AND deleted_at IS NULL
             AND ${text ? sql`(lower(name) LIKE ${`%${text}%`} OR lower(code) LIKE ${`${text}%`})` : sql`true`}
           ORDER BY lower(name), id LIMIT ${SHARED_LIMIT}`,
    );
    return found.map(toShared);
  } catch (error) {
    logSoftFail(ctx.orgId, 'customers.listSharedCustomers', error);
    return [];
  }
});

/**
 * A link must be checked, so these reads do not fail soft: when the registry cannot be read the
 * save stops with a plain message, and the cause is logged.
 */
function registryUnreadable(ctx: DomainContext, where: string, error: unknown): never {
  logSoftFail(ctx.orgId, where, error);
  throw conflict('KitStak customers could not be read. Try again.');
}

/** One live shared customer of this workspace, or null (another workspace's id finds nothing). */
export const getSharedCustomer = scoped(async function getSharedCustomer(
  ctx: DomainContext,
  id: string,
): Promise<SharedCustomer | null> {
  if (!UUID.test(id)) return null;
  try {
    const [row] = await rows<SharedRow>(
      siblingDb,
      sql`SELECT ${SHARED_COLUMNS} FROM core.customers
           WHERE org_id = ${ctx.orgId}::uuid AND id = ${id}::uuid AND deleted_at IS NULL`,
    );
    return row ? toShared(row) : null;
  } catch (error) {
    return registryUnreadable(ctx, 'customers.getSharedCustomer', error);
  }
});

/** The live shared customers with exactly this name (case aside), at most 20. */
export const sharedCustomersNamed = scoped(async function sharedCustomersNamed(
  ctx: DomainContext,
  name: string,
): Promise<SharedCustomer[]> {
  const clean = name.trim().toLowerCase();
  if (!clean) return [];
  try {
    const found = await rows<SharedRow>(
      siblingDb,
      sql`SELECT ${SHARED_COLUMNS} FROM core.customers
           WHERE org_id = ${ctx.orgId}::uuid AND deleted_at IS NULL AND lower(trim(name)) = ${clean}
           ORDER BY id LIMIT 20`,
    );
    return found.map(toShared);
  } catch (error) {
    return registryUnreadable(ctx, 'customers.sharedCustomersNamed', error);
  }
});

/**
 * Whether `id` is a live shared customer of this workspace, for a client that is to point at it
 * (fix list F-129: never another workspace's customer, never a deleted one). It decides a write, so
 * it does not fail soft: when the registry cannot be read it throws, and nothing is saved.
 */
export const isLiveSharedCustomer = scoped(async function isLiveSharedCustomer(
  ctx: DomainContext,
  id: string,
): Promise<boolean> {
  return (await getSharedCustomer(ctx, id)) !== null;
});
