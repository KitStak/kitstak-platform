/**
 * Setup records: sites, clients, job types, items and extra services (VAS catalog).
 * Labor classes and rates live in labor.ts. Every write: permission check, one transaction,
 * one activity row. Parents are soft deleted, never hard deleted.
 */
import { unitCode } from '@kitstak/db/units';
import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { nativeCodes, setNativeCode } from '@kitstak/db/native-catalog';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { clients, items, jobTypes, sites, vasServices } from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { clientLookAlikeMessage, matchClientName, nameList } from '@/lib/client-names';
import {
  getSharedCustomer,
  isLiveSharedCustomer,
  listSharedCustomers,
  sharedCodeHolder,
  sharedCustomersNamed,
  type SharedCustomer,
  suggestSharedCode,
} from '@/server/integrations/customers';
import { assertCrmRecordVisible } from '@/server/integrations/crm-viewer';
import { isWarehouseClient, warehouseClientIds } from '@/server/integrations/wms';
import type { PartsOwnerValue, PricingModelValue, StreamSource, VasBilling } from '@/lib/constants';
import type {
  ClientDTO,
  ItemDTO,
  LinkableCustomerDTO,
  JobTypeDTO,
  SiteDTO,
  VasServiceDTO,
} from '@/lib/types';
import {
  assertVersion,
  cleanText,
  defined,
  diff,
  hideUnless,
  inTx,
  iso,
  isoRequired,
  isUuid,
  isValidTimezone,
  rows,
  todayInZone,
  type DomainContext,
} from './_shared';
import { codeFromName, freeCode, restoreRow, softDeleteRow } from './_crud';
import { requirePulse, type PulseAccess } from './access';
import { seesDeleted } from './deleted';
import { logActivity } from './activity';
import { recomputeJobs } from './job-stats';
import { finishWrite, newTouched, restampUsage } from './recalc';
import { loadSettings } from './settings';

type Money = Pick<PulseAccess, 'seesMoney'>;
const bump = sql`version + 1`;

/* ---------------------------------------------------------------- sites */

type SiteRow = typeof sites.$inferSelect;
export function toSiteDTO(row: SiteRow): SiteDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    timezone: row.timezone,
    isDefault: row.isDefault,
    wmsWarehouseId: row.wmsWarehouseId,
    archivedAt: iso(row.archivedAt),
    today: todayInZone(row.timezone),
  };
}

export const listSites = scoped(async function listSites(
  ctx: DomainContext,
  executor: Executor = db,
): Promise<SiteDTO[]> {
  await requirePulse(ctx, 'pulse:read');
  await loadSettings(ctx.orgId, executor);
  const found = await executor
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt)))
    .orderBy(sql`${sites.isDefault} desc`, asc(sites.name));
  return found.map(toSiteDTO);
});

export const getSiteRow = scoped(async function getSiteRow(
  ctx: DomainContext,
  siteId: string,
  executor: Executor = db,
): Promise<SiteRow> {
  const [row] = isUuid(siteId)
    ? await executor
        .select()
        .from(sites)
        .where(and(eq(sites.orgId, ctx.orgId), eq(sites.id, siteId), isNull(sites.deletedAt)))
    : [];
  if (!row) throw notFound('That site');
  return row;
});

/** The site to use when none is given: the person's pick when valid, else the default site. */
export const resolveSite = scoped(async function resolveSite(
  ctx: DomainContext,
  siteId: string | null | undefined,
  executor: Executor = db,
): Promise<SiteRow> {
  await loadSettings(ctx.orgId, executor);
  if (siteId) return getSiteRow(ctx, siteId, executor);
  const found = await executor
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt)))
    .orderBy(sql`${sites.isDefault} desc`, asc(sites.createdAt))
    .limit(1);
  if (!found[0]) throw invalid('This workspace has no site yet. Add one in Settings.');
  return found[0];
});

export interface SiteInput {
  code?: string | null;
  name: string;
  timezone: string;
  isDefault?: boolean;
}

export const createSite = scoped(async function createSite(
  ctx: DomainContext,
  input: SiteInput,
): Promise<SiteDTO> {
  await requirePulse(ctx, 'settings:manage');
  const name = cleanText(input.name);
  if (!name) throw invalid('Give the site a name.', { name: 'Give the site a name.' });
  if (!isValidTimezone(input.timezone))
    throw invalid('Pick a time zone from the list.', { timezone: 'Pick a time zone from the list.' });
  return inTx(async (tx) => {
    await loadSettings(ctx.orgId, tx);
    const code = await freeCode(tx, ctx.orgId, 'sites', cleanText(input.code) ?? codeFromName(name, 10));
    if (input.isDefault)
      await tx
        .update(sites)
        .set({ isDefault: false })
        .where(and(eq(sites.orgId, ctx.orgId), eq(sites.isDefault, true)));
    const [row] = await tx
      .insert(sites)
      .values({ orgId: ctx.orgId, code, name, timezone: input.timezone, isDefault: Boolean(input.isDefault) })
      .returning();
    await logActivity(tx, ctx, {
      verb: 'site.created',
      entityType: 'site',
      entityId: row!.id,
      after: { code, name, timezone: input.timezone },
    });
    return toSiteDTO(row!);
  });
});

export const updateSite = scoped(async function updateSite(
  ctx: DomainContext,
  siteId: string,
  patch: Partial<SiteInput> & { archived?: boolean },
): Promise<SiteDTO> {
  await requirePulse(ctx, 'settings:manage');
  if (patch.timezone !== undefined && !isValidTimezone(patch.timezone))
    throw invalid('Pick a time zone from the list.', { timezone: 'Pick a time zone from the list.' });
  return inTx(async (tx) => {
    const before = await getSiteRow(ctx, siteId, tx);
    if (patch.archived && before.isDefault)
      throw conflict('The default site cannot be archived. Make another site the default first.');
    if (patch.isDefault === true)
      await tx
        .update(sites)
        .set({ isDefault: false })
        .where(and(eq(sites.orgId, ctx.orgId), eq(sites.isDefault, true)));
    if (patch.isDefault === false && before.isDefault)
      throw conflict('Pick another site as the default instead.');
    const values = defined({
      code: patch.code === undefined ? undefined : (cleanText(patch.code) ?? before.code),
      name: patch.name === undefined ? undefined : (cleanText(patch.name) ?? before.name),
      timezone: patch.timezone,
      isDefault: patch.isDefault,
      archivedAt: patch.archived === undefined ? undefined : patch.archived ? new Date() : null,
    });
    const [row] = await tx
      .update(sites)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(sites.id, before.id))
      .returning();
    const change = diff(before as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (change)
      await logActivity(tx, ctx, {
        verb: 'site.updated',
        entityType: 'site',
        entityId: before.id,
        ...change,
      });
    // "Today" at the site moved, so the last 30 days and the days left of its open jobs moved with it.
    if (patch.timezone !== undefined && patch.timezone !== before.timezone) {
      const open = await rows<{ id: string }>(
        tx,
        sql`SELECT id FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND site_id = ${before.id} AND deleted_at IS NULL AND status IN ('planned', 'active', 'on_hold')`,
      );
      if (open.length > 0)
        await recomputeJobs(
          tx,
          ctx,
          open.map((job) => job.id),
        );
    }
    return toSiteDTO(row!);
  });
});

export const deleteSite = scoped(async function deleteSite(
  ctx: DomainContext,
  siteId: string,
): Promise<void> {
  await requirePulse(ctx, 'settings:manage');
  await inTx(async (tx) => {
    const before = await getSiteRow(ctx, siteId, tx);
    if (before.isDefault)
      throw conflict('The default site cannot be deleted. Make another site the default first.');
    const [used] = await rows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND site_id = ${siteId} AND deleted_at IS NULL`,
    );
    if ((used?.n ?? 0) > 0)
      throw conflict('This site still has jobs. Move or delete them first, or archive the site.');
    await softDeleteRow(tx, ctx.orgId, 'sites', siteId, 'That site');
    await logActivity(tx, ctx, {
      verb: 'site.deleted',
      entityType: 'site',
      entityId: siteId,
      before: { code: before.code, name: before.name },
    });
  });
});

/* ---------------------------------------------------------------- clients */

type ClientRow = typeof clients.$inferSelect;
export function toClientDTO(
  row: ClientRow,
  access: Money,
  counts?: { jobCount: number; openJobCount: number },
): ClientDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status as 'active' | 'inactive',
    contactName: row.contactName,
    contactEmail: row.contactEmail,
    phone: row.phone,
    targetMarginBp: hideUnless(access.seesMoney, row.targetMarginBp),
    paymentTermsDays: row.paymentTermsDays,
    partsOwner: row.partsOwner as PartsOwnerValue | null,
    notes: row.notes,
    color: row.color,
    coreCustomerId: row.coreCustomerId,
    crmAccountItemId: row.crmAccountItemId,
    source: row.source as StreamSource,
    isSample: row.isSample,
    version: row.version,
    ...(counts ?? {}),
    createdAt: isoRequired(row.createdAt),
    updatedAt: isoRequired(row.updatedAt),
    deletedAt: iso(row.deletedAt),
  };
}

export const listClients = scoped(async function listClients(
  ctx: DomainContext,
  options: { q?: string | null; includeInactive?: boolean; includeDeleted?: boolean } = {},
): Promise<ClientDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  // Deleted clients are for people who may manage jobs and clients, the same right as deleted jobs (deleted.ts).
  if (options.includeDeleted) await requirePulse(ctx, 'job:manage');
  const q = cleanText(options.q)
    ?.toLowerCase()
    .replace(/[%_\\]/g, '');
  const found = await db
    .select()
    .from(clients)
    .where(
      and(
        eq(clients.orgId, ctx.orgId),
        options.includeDeleted ? undefined : isNull(clients.deletedAt),
        options.includeInactive === false ? eq(clients.status, 'active') : undefined,
        q
          ? sql`(lower(${clients.name}) like ${`%${q}%`} or lower(${clients.code}) like ${`${q}%`})`
          : undefined,
      ),
    )
    .orderBy(sql`lower(${clients.name})`);
  const counts = await rows<{ client_id: string; n: number; open: number }>(
    db,
    sql`SELECT client_id, count(*)::int AS n, count(*) FILTER (WHERE status IN ('active', 'on_hold'))::int AS open
          FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL GROUP BY client_id`,
  );
  const byClient = new Map(counts.map((row) => [row.client_id, row]));
  const customers = found.flatMap((row) => (row.coreCustomerId ? [row.coreCustomerId] : []));
  const inWarehouse = customers.length > 0 ? await warehouseClientIds(ctx, customers) : null;
  return found.map((row) => ({
    ...toClientDTO(row, access, {
      jobCount: byClient.get(row.id)?.n ?? 0,
      openJobCount: byClient.get(row.id)?.open ?? 0,
    }),
    warehouseClient: isWarehouseClient(row.coreCustomerId, inWarehouse),
  }));
});

export const getClientRow = scoped(async function getClientRow(
  ctx: DomainContext,
  clientId: string,
  executor: Executor = db,
  includeDeleted = false,
): Promise<ClientRow> {
  const [row] = isUuid(clientId)
    ? await executor
        .select()
        .from(clients)
        .where(
          and(
            eq(clients.orgId, ctx.orgId),
            eq(clients.id, clientId),
            includeDeleted ? undefined : isNull(clients.deletedAt),
          ),
        )
    : [];
  if (!row) throw notFound('That client');
  return row;
});

export const getClient = scoped(async function getClient(
  ctx: DomainContext,
  clientId: string,
): Promise<ClientDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  // A deleted client is found only for a person who may manage clients (deleted.ts).
  const row = await getClientRow(ctx, clientId, db, seesDeleted(ctx, access));
  const [counts] = await rows<{ n: number; open: number }>(
    db,
    sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE status IN ('active', 'on_hold'))::int AS open
          FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND client_id = ${row.id} AND deleted_at IS NULL`,
  );
  return toClientDTO(row, access, { jobCount: counts?.n ?? 0, openJobCount: counts?.open ?? 0 });
});

/**
 * A client can be found three ways (SPEC 5.1): its Pulse id, the `core.customers` id (equal to
 * the WMS client id), or the CRM account item id. Returns null when nothing matches.
 */
export const findClientByRef = scoped(async function findClientByRef(
  ctx: DomainContext,
  ref: { pulseClientId?: string | null; coreCustomerId?: string | null; crmAccountItemId?: string | null },
): Promise<ClientDTO | null> {
  const access = await requirePulse(ctx, 'pulse:read');
  const tries: [
    typeof clients.id | typeof clients.coreCustomerId | typeof clients.crmAccountItemId,
    string | null | undefined,
  ][] = [
    [clients.id, ref.pulseClientId],
    [clients.coreCustomerId, ref.coreCustomerId],
    [clients.crmAccountItemId, ref.crmAccountItemId],
  ];
  for (const [column, value] of tries) {
    if (!value || !isUuid(value)) continue;
    const [row] = await db
      .select()
      .from(clients)
      .where(and(eq(clients.orgId, ctx.orgId), eq(column, value), isNull(clients.deletedAt)));
    if (row) return toClientDTO(row, access);
  }
  return null;
});

export interface ClientInput {
  code?: string | null;
  name: string;
  status?: 'active' | 'inactive';
  contactName?: string | null;
  contactEmail?: string | null;
  phone?: string | null;
  targetMarginBp?: number | null;
  paymentTermsDays?: number | null;
  partsOwner?: PartsOwnerValue | null;
  notes?: string | null;
  color?: string | null;
  coreCustomerId?: string | null;
  crmAccountItemId?: string | null;
  source?: StreamSource;
  sourceRef?: string | null;
  isSample?: boolean;
  /** Say yes to a new client whose name is close to one you have (only read when the guard is on). */
  confirmNew?: boolean;
}

/**
 * Options for the paths where a person types a client name (server actions and API routes). They
 * turn the look alike guard on. Imports, sync, seed and sample data call without it: their names
 * come from a file or another app, and a person has already had the chance to check them.
 */
export interface ClientGuardOptions {
  readonly guardLookAlike?: boolean;
}

/**
 * The one look alike guard of the server. Refuses `name` when it is close to a client that exists
 * without being its exact name or code. `fields` are the form boxes that get the message.
 */
export const assertClientNameNotLookAlike = scoped(async function assertClientNameNotLookAlike(
  tx: Executor,
  ctx: DomainContext,
  name: string | null | undefined,
  fields: readonly string[],
  message: (typed: string, names: readonly string[]) => string = clientLookAlikeMessage,
): Promise<void> {
  const typed = cleanText(name) ?? '';
  const close = await findClientLookAlikes(tx, ctx, typed);
  if (close.length === 0) return;
  const text = message(
    typed,
    close.map((client) => client.name),
  );
  throw invalid(text, {
    ...Object.fromEntries(fields.map((field) => [field, text])),
    clientLookAlike: nameList(close.map((client) => client.name)),
  });
}, 1);

/** Codes of live clients that start like `base`, upper case. */
async function clientCodesLike(tx: Executor, orgId: string, base: string): Promise<string[]> {
  const found = await rows<{ code: string }>(
    tx,
    sql`SELECT upper(code) AS code FROM pulse.clients WHERE org_id = ${orgId} AND deleted_at IS NULL AND upper(code) LIKE ${`${base.toUpperCase().slice(0, 16)}%`}`,
  );
  return found.map((row) => row.code);
}

/**
 * The code a new client called `name` gets when none is typed: Pulse's code from the name
 * (HARBOR-ROAST-COLLE, then HARBOR-ROAST-COLLE-2), free among this workspace's clients and its
 * shared customers, archived ones included (fix list F-29, ADR-009).
 */
async function freeClientCode(tx: Executor, ctx: DomainContext, name: string): Promise<string> {
  const base = codeFromName(name);
  const own = await clientCodesLike(tx, ctx.orgId, base);
  const suggestion = await suggestSharedCode(ctx, name, { base, separator: '-', alsoTaken: own });
  return suggestion.code ?? (await freeCode(tx, ctx.orgId, 'clients', base));
}

/** The code suggested for a new client called `name` (the New client form). The person can change it. */
export const suggestClientCode = scoped(async function suggestClientCode(
  ctx: DomainContext,
  name: string,
): Promise<{ code: string }> {
  await requirePulse(ctx, 'job:manage');
  return { code: name.trim() ? await freeClientCode(db, ctx, name) : '' };
});

/**
 * The workspace's live shared customers for the New client form (fix list F-29, ADR-025), each with
 * the Pulse client that already links to it. At most 200, by name; `q` narrows by name or code.
 */
export const listLinkableCustomers = scoped(async function listLinkableCustomers(
  ctx: DomainContext,
  q: string | null = null,
): Promise<LinkableCustomerDTO[]> {
  await requirePulse(ctx, 'job:manage');
  const shared = await listSharedCustomers(ctx, q);
  if (shared.length === 0) return [];
  const linked = await rows<{ core_customer_id: string; id: string; name: string }>(
    db,
    sql`SELECT core_customer_id::text AS core_customer_id, id::text AS id, name FROM pulse.clients
         WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND core_customer_id IS NOT NULL`,
  );
  const byCustomer = new Map(linked.map((row) => [row.core_customer_id, row]));
  return shared.map((customer) => {
    const client = byCustomer.get(customer.id);
    return { ...customer, clientId: client?.id ?? null, clientName: client?.name ?? null };
  });
});

/** The live clients that already stand for these shared customers, by customer id. */
async function clientsLinkedTo(
  tx: Executor,
  orgId: string,
  coreCustomerIds: readonly string[],
): Promise<Map<string, { id: string; name: string }>> {
  if (coreCustomerIds.length === 0) return new Map();
  const found = await rows<{ core_customer_id: string; id: string; name: string }>(
    tx,
    sql`SELECT core_customer_id::text AS core_customer_id, id::text AS id, name FROM pulse.clients
         WHERE org_id = ${orgId} AND deleted_at IS NULL
           AND core_customer_id IN (${sql.join(
             coreCustomerIds.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})`,
  );
  return new Map(found.map((row) => [row.core_customer_id, { id: row.id, name: row.name }]));
}

/**
 * The shared customer a person's new client stands for: the one picked, or the one with exactly the
 * typed name that no Pulse client has yet. More than one free customer with that name needs a pick.
 * `nameField` is the box the name was typed in: `name` in Settings, `clientName` on a job form,
 * which has no customer picker, so there the person is sent to Settings to pick one.
 */
async function sharedCustomerFor(
  tx: Executor,
  ctx: DomainContext,
  input: ClientInput,
  nameField: 'name' | 'clientName' = 'name',
): Promise<SharedCustomer | null> {
  const picked = input.coreCustomerId ?? null;
  const found = picked ? await getSharedCustomer(ctx, picked) : null;
  if (picked && !found) {
    const text = 'That KitStak customer was deleted or is not in this workspace. Pick another one.';
    throw invalid(text, { coreCustomerId: text });
  }
  const candidates = found ? [found] : await sharedCustomersNamed(ctx, input.name);
  if (candidates.length === 0) return null;
  const linked = await clientsLinkedTo(
    tx,
    ctx.orgId,
    candidates.map((customer) => customer.id),
  );
  const free = candidates.filter((customer) => !linked.has(customer.id));
  if (free.length === 0) {
    const customer = candidates[0]!;
    const text = `${customer.name} is already your client ${linked.get(customer.id)!.name}. Use that client.`;
    throw invalid(text, picked ? { coreCustomerId: text } : { [nameField]: text });
  }
  if (free.length > 1) {
    if (nameField === 'clientName') {
      const text = `More than one KitStak customer is called ${free[0]!.name}. Add the client under Settings, Catalogs first, where you can pick the one it stands for.`;
      throw invalid(text, { clientName: text });
    }
    const text = `More than one KitStak customer is called ${free[0]!.name}. Pick the one this client stands for.`;
    throw invalid(text, { coreCustomerId: text });
  }
  return free[0]!;
}

/**
 * ADR-025: Core owns the customer, so a client a person makes stands for a shared customer when it
 * is one (see `sharedCustomerFor`), instead of being a second, unlinked copy of it. That holds for a
 * client made in Settings (`createClient` with `guardLookAlike`) and for one made by saving a job
 * with a typed new client name (the new job form and quick add, `ensureClientByName`). Imports use the batch lookup in imports.ts (F-29).
 * Without a typed code the client takes the customer's code when no other Pulse client has it.
 * Blank contact fields come from the customer. Two saves at once are stopped by the unique index
 * (clients_core_customer_key).
 */
async function linkSharedCustomer(
  tx: Executor,
  ctx: DomainContext,
  input: ClientInput,
  nameField: 'name' | 'clientName' = 'name',
): Promise<ClientInput> {
  const shared = await sharedCustomerFor(tx, ctx, input, nameField);
  if (!shared) return input;
  const picked = Boolean(input.coreCustomerId);
  let code = cleanText(input.code);
  if (!code) {
    const [taken] = await rows<{ id: string }>(
      tx,
      sql`SELECT id FROM pulse.clients WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND lower(code) = ${shared.code.toLowerCase()} LIMIT 1`,
    );
    code = taken ? null : shared.code;
  }
  return {
    ...input,
    // Found by its name: the client takes the name as the customer spells it.
    name: picked ? input.name : shared.name,
    coreCustomerId: shared.id,
    code,
    contactName: cleanText(input.contactName) ?? shared.contactName,
    contactEmail: cleanText(input.contactEmail) ?? shared.contactEmail,
    phone: cleanText(input.phone) ?? shared.phone,
  };
}

/**
 * A code a person typed for a new client, or a new code typed for one: not the code of another live client, and not the code of
 * a shared customer of the workspace other than the one the client links to. A deleted customer's
 * code stays reserved (ADR-009), since other apps still point at it.
 */
async function assertTypedClientCodeFree(
  tx: Executor,
  ctx: DomainContext,
  code: string,
  coreCustomerId: string | null,
): Promise<void> {
  const [mine] = await rows<{ name: string }>(
    tx,
    sql`SELECT name FROM pulse.clients WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND lower(code) = ${code.toLowerCase()} LIMIT 1`,
  );
  // The whole sentence goes under the box: the form shows field messages in place of a toast.
  if (mine) {
    const text = `The code ${code} is already used by your client ${mine.name}. Use another code.`;
    throw invalid(text, { code: text });
  }
  const shared = await sharedCodeHolder(ctx, code, coreCustomerId);
  if (!shared) return;
  const text = shared.archived
    ? `The code ${shared.code} belonged to ${shared.name}, which was deleted. Use another code.`
    : `The code ${shared.code} is already used by ${shared.name} in another KitStak app. Use another code.`;
  throw invalid(text, { code: text });
}

const NOT_OUR_CUSTOMER = 'That KitStak customer was deleted or is not in this workspace. Pick another one.';

/**
 * A client points only at a live shared customer of the session's workspace (fix list F-129). The id
 * comes from the request, so it is checked before anything uses it, the code check included.
 */
async function assertOwnCustomer(
  ctx: DomainContext,
  coreCustomerId: string | null | undefined,
): Promise<void> {
  if (!coreCustomerId) return;
  if (!(await isLiveSharedCustomer(ctx, coreCustomerId)))
    throw invalid(NOT_OUR_CUSTOMER, { coreCustomerId: NOT_OUR_CUSTOMER });
}

export const insertClient = scoped(async function insertClient(
  tx: Executor,
  ctx: DomainContext,
  input: ClientInput,
): Promise<ClientRow> {
  const name = cleanText(input.name);
  if (!name) throw invalid('Give the client a name.', { name: 'Give the client a name.' });
  // Every path that makes a client comes through here (fix list F-129).
  await assertOwnCustomer(ctx, input.coreCustomerId);
  if (input.crmAccountItemId)
    await assertCrmRecordVisible(ctx, 'crm_account', input.crmAccountItemId, 'crmAccountItemId');
  await loadSettings(ctx.orgId, tx);
  const wanted = cleanText(input.code);
  const code = wanted ?? (await freeClientCode(tx, ctx, name));
  const [row] = await tx
    .insert(clients)
    .values({
      orgId: ctx.orgId,
      code,
      name,
      status: input.status ?? 'active',
      contactName: cleanText(input.contactName),
      contactEmail: cleanText(input.contactEmail),
      phone: cleanText(input.phone),
      targetMarginBp: input.targetMarginBp ?? null,
      paymentTermsDays: input.paymentTermsDays ?? null,
      partsOwner: input.partsOwner ?? null,
      notes: cleanText(input.notes),
      color: input.color ?? null,
      coreCustomerId: input.coreCustomerId ?? null,
      crmAccountItemId: input.crmAccountItemId ?? null,
      source: input.source ?? 'manual',
      sourceRef: input.sourceRef ?? null,
      isSample: Boolean(input.isSample),
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning();
  await logActivity(tx, ctx, {
    verb: 'client.created',
    entityType: 'client',
    entityId: row!.id,
    clientId: row!.id,
    after: { code, name },
  });
  return row!;
}, 1);

export const createClient = scoped(async function createClient(
  ctx: DomainContext,
  input: ClientInput,
  options: ClientGuardOptions = {},
): Promise<ClientDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    // Two clients with one name split the profit of that client in two, and a file could not tell them apart.
    const name = cleanText(input.name);
    if (name) {
      const [same] = await tx
        .select({ id: clients.id })
        .from(clients)
        .where(
          and(
            eq(clients.orgId, ctx.orgId),
            isNull(clients.deletedAt),
            sql`lower(${clients.name}) = ${name.toLowerCase()}`,
          ),
        );
      if (same)
        throw invalid(
          `You already have a client called ${name}. Use that one, or give this one another name.`,
          { name: `You already have a client called ${name}.` },
        );
    }
    // The linked customer is checked first: the code check below trusts it (fix list F-129).
    await assertOwnCustomer(ctx, input.coreCustomerId);
    // A client a person makes links to the shared customer it is (fix list F-29, ADR-025).
    const linked = options.guardLookAlike ? await linkSharedCustomer(tx, ctx, input) : input;
    // A code a person typed is checked here, so the form names the problem (fix list F-29).
    const typedCode = cleanText(input.code);
    if (options.guardLookAlike && typedCode)
      await assertTypedClientCodeFree(tx, ctx, typedCode, linked.coreCustomerId ?? null);
    // A name close to a client you have needs a clear yes, the same as on quick add.
    if (options.guardLookAlike && !input.confirmNew)
      await assertClientNameNotLookAlike(
        tx,
        ctx,
        name,
        ['name'],
        (typed, names) =>
          `${typed} looks like ${nameList(names)}, a client you already have. Use that client, or choose Add as a new client.`,
      );
    return toClientDTO(await insertClient(tx, ctx, linked), access);
  });
});

/**
 * Finds a live client by exact name or code (no case), or makes one, linked to the shared customer
 * of that name when there is one (`linkSharedCustomer`). Used when a job is saved with a typed client
 * name: the new job form, quick add and a job made from a scenario.
 */
export const ensureClientByName = scoped(async function ensureClientByName(
  tx: Executor,
  ctx: DomainContext,
  name: string,
): Promise<ClientRow> {
  const clean = cleanText(name);
  if (!clean)
    throw invalid('Pick a client or type a new client name.', {
      clientName: 'Pick a client or type a new client name.',
    });
  const [found] = await tx
    .select()
    .from(clients)
    .where(
      and(
        eq(clients.orgId, ctx.orgId),
        isNull(clients.deletedAt),
        sql`(lower(${clients.name}) = ${clean.toLowerCase()} or lower(${clients.code}) = ${clean.toLowerCase()})`,
      ),
    )
    .limit(1);
  if (found) return found;
  return insertClient(tx, ctx, await linkSharedCustomer(tx, ctx, { name: clean }, 'clientName'));
}, 1);

/**
 * Live clients whose name is close to `name` without being it ("Harbor" next to "Harbor Roast
 * Collective"). Empty when `name` is the exact name or code of a client, since that one is used.
 */
export const findClientLookAlikes = scoped(async function findClientLookAlikes(
  tx: Executor,
  ctx: DomainContext,
  name: string,
): Promise<{ id: string; name: string; code: string }[]> {
  const clean = cleanText(name);
  if (!clean) return [];
  const live = await tx
    .select({ id: clients.id, name: clients.name, code: clients.code })
    .from(clients)
    .where(and(eq(clients.orgId, ctx.orgId), isNull(clients.deletedAt)));
  return [...matchClientName(clean, live).lookAlikes];
}, 1);

/**
 * A rename is a typed client name too, so it gets the same two checks as a new client: never the
 * exact name of another client, and (with the guard on) a clear yes for a name close to another
 * client. The client's own old name does not count, so fixing a slip in a name is never asked about.
 */
export const updateClient = scoped(async function updateClient(
  ctx: DomainContext,
  clientId: string,
  patch: Partial<ClientInput>,
  version?: number | null,
  options: ClientGuardOptions = {},
): Promise<ClientDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const before = await getClientRow(ctx, clientId, tx);
    assertVersion(before.version, version);
    const renamed = cleanText(patch.name);
    if (renamed && renamed.toLowerCase() !== before.name.toLowerCase()) {
      const others = (
        await tx
          .select({ id: clients.id, name: clients.name, code: clients.code })
          .from(clients)
          .where(and(eq(clients.orgId, ctx.orgId), isNull(clients.deletedAt)))
      ).filter((client) => client.id !== before.id);
      if (others.some((client) => client.name.trim().toLowerCase() === renamed.toLowerCase()))
        throw invalid(`You already have a client called ${renamed}. Give this one another name.`, {
          name: `You already have a client called ${renamed}.`,
        });
      if (options.guardLookAlike && !patch.confirmNew) {
        const close = matchClientName(
          renamed,
          others.map((client) => ({ ...client, code: null })),
        ).lookAlikes;
        if (close.length > 0) {
          const names = nameList(close.map((client) => client.name));
          const text = `${renamed} looks like ${names}, a client you already have. Keep the old name, or choose Rename anyway.`;
          throw invalid(text, { name: text, clientLookAlike: names });
        }
      }
    }
    // A new link points only at a live customer of this workspace, checked before the code check
    // below trusts it (fix list F-129). An unchanged link stays, even when its customer was deleted.
    if (patch.coreCustomerId && patch.coreCustomerId.toLowerCase() !== before.coreCustomerId?.toLowerCase())
      await assertOwnCustomer(ctx, patch.coreCustomerId);
    // The same for its CRM account: a new one must be a record this person may be shown (F-173).
    if (
      patch.crmAccountItemId &&
      patch.crmAccountItemId.toLowerCase() !== before.crmAccountItemId?.toLowerCase()
    )
      await assertCrmRecordVisible(ctx, 'crm_account', patch.crmAccountItemId, 'crmAccountItemId');
    // A new code a person types gets the same check as on a new client (fix list F-29). An unchanged
    // code, or the code of the shared customer this client links to, stays allowed.
    const newCode = patch.code === undefined ? null : cleanText(patch.code);
    if (options.guardLookAlike && newCode && newCode.toLowerCase() !== before.code.toLowerCase())
      await assertTypedClientCodeFree(
        tx,
        ctx,
        newCode,
        patch.coreCustomerId === undefined ? before.coreCustomerId : patch.coreCustomerId,
      );
    const values = defined({
      code: patch.code === undefined ? undefined : (cleanText(patch.code) ?? before.code),
      name: patch.name === undefined ? undefined : (cleanText(patch.name) ?? before.name),
      status: patch.status,
      contactName: patch.contactName === undefined ? undefined : cleanText(patch.contactName),
      contactEmail: patch.contactEmail === undefined ? undefined : cleanText(patch.contactEmail),
      phone: patch.phone === undefined ? undefined : cleanText(patch.phone),
      targetMarginBp: patch.targetMarginBp,
      paymentTermsDays: patch.paymentTermsDays,
      partsOwner: patch.partsOwner,
      notes: patch.notes === undefined ? undefined : cleanText(patch.notes),
      color: patch.color,
      coreCustomerId: patch.coreCustomerId,
      crmAccountItemId: patch.crmAccountItemId,
    });
    const change = diff(before as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (!change) return toClientDTO(before, access);
    const [row] = await tx
      .update(clients)
      .set({ ...values, version: bump, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(clients.id, before.id))
      .returning();
    await logActivity(tx, ctx, {
      verb: 'client.updated',
      entityType: 'client',
      entityId: before.id,
      clientId: before.id,
      ...change,
    });
    if ('partsOwner' in change.after || 'targetMarginBp' in change.after) {
      // Parts owner feeds usage stamps; target margin feeds risk. Both touch every job of the client.
      const jobs = await rows<{ id: string; site_id: string }>(
        tx,
        sql`SELECT id, site_id FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND client_id = ${before.id}`,
      );
      if ('partsOwner' in change.after) await restampUsage(tx, ctx.orgId, sql`j.client_id = ${before.id}`);
      const touched = newTouched();
      for (const job of jobs) touched.jobIds.add(job.id);
      await finishWrite(tx, ctx, touched);
    }
    return toClientDTO(row!, access);
  });
});

export const deleteClient = scoped(async function deleteClient(
  ctx: DomainContext,
  clientId: string,
): Promise<void> {
  await requirePulse(ctx, 'job:manage');
  await inTx(async (tx) => {
    const before = await getClientRow(ctx, clientId, tx);
    const [used] = await rows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND client_id = ${clientId} AND deleted_at IS NULL`,
    );
    if ((used?.n ?? 0) > 0)
      throw conflict('This client has jobs. Delete the jobs first, or mark the client inactive.');
    await softDeleteRow(tx, ctx.orgId, 'clients', clientId, 'That client');
    await logActivity(tx, ctx, {
      verb: 'client.deleted',
      entityType: 'client',
      entityId: clientId,
      clientId,
      before: { code: before.code, name: before.name },
    });
  });
});

export const restoreClient = scoped(async function restoreClient(
  ctx: DomainContext,
  clientId: string,
): Promise<ClientDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    await restoreRow(tx, ctx.orgId, 'clients', clientId, 'That client');
    await logActivity(tx, ctx, {
      verb: 'client.restored',
      entityType: 'client',
      entityId: clientId,
      clientId,
    });
    return toClientDTO(await getClientRow(ctx, clientId, tx), access);
  });
});

/* ---------------------------------------------------------------- job types */

type JobTypeRow = typeof jobTypes.$inferSelect;
export function toJobTypeDTO(row: JobTypeRow, access: Money): JobTypeDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    unitLabel: row.unitLabel,
    defaultPricingModel: row.defaultPricingModel as PricingModelValue,
    defaultLaborClassId: row.defaultLaborClassId,
    defaultStandardUph: row.defaultStandardUph,
    targetMarginBp: hideUnless(access.seesMoney, row.targetMarginBp),
    color: row.color,
    icon: row.icon,
    position: row.position,
    isBuiltin: row.isBuiltin,
    archivedAt: iso(row.archivedAt),
  };
}

export const listJobTypes = scoped(async function listJobTypes(
  ctx: DomainContext,
  options: { includeArchived?: boolean } = {},
): Promise<JobTypeDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  await loadSettings(ctx.orgId);
  const found = await db
    .select()
    .from(jobTypes)
    .where(
      and(
        eq(jobTypes.orgId, ctx.orgId),
        isNull(jobTypes.deletedAt),
        options.includeArchived ? undefined : isNull(jobTypes.archivedAt),
      ),
    )
    .orderBy(asc(jobTypes.position), sql`lower(${jobTypes.name})`);
  return found.map((row) => toJobTypeDTO(row, access));
});

export const getJobTypeRow = scoped(async function getJobTypeRow(
  ctx: DomainContext,
  jobTypeId: string,
  executor: Executor = db,
): Promise<JobTypeRow> {
  const [row] = isUuid(jobTypeId)
    ? await executor
        .select()
        .from(jobTypes)
        .where(and(eq(jobTypes.orgId, ctx.orgId), eq(jobTypes.id, jobTypeId), isNull(jobTypes.deletedAt)))
    : [];
  if (!row) throw notFound('That job type');
  return row;
});

export interface JobTypeInput {
  code?: string | null;
  name: string;
  unitLabel?: string;
  defaultPricingModel?: PricingModelValue;
  defaultLaborClassId?: string | null;
  defaultStandardUph?: string | null;
  targetMarginBp?: number | null;
  color?: string | null;
  icon?: string | null;
  position?: number;
}

export const insertJobType = scoped(async function insertJobType(
  tx: Executor,
  ctx: DomainContext,
  input: JobTypeInput,
): Promise<JobTypeRow> {
  const name = cleanText(input.name);
  if (!name) throw invalid('Give the job type a name.', { name: 'Give the job type a name.' });
  await loadSettings(ctx.orgId, tx);
  const code = cleanText(input.code) ?? (await freeCode(tx, ctx.orgId, 'job_types', codeFromName(name)));
  const [row] = await tx
    .insert(jobTypes)
    .values({
      orgId: ctx.orgId,
      code,
      name,
      unitLabel: cleanText(input.unitLabel) ?? 'units',
      defaultPricingModel: input.defaultPricingModel ?? 'per_unit',
      defaultLaborClassId: input.defaultLaborClassId ?? null,
      defaultStandardUph: input.defaultStandardUph ?? null,
      targetMarginBp: input.targetMarginBp ?? null,
      color: input.color ?? null,
      icon: input.icon ?? null,
      position: input.position ?? 0,
    })
    .returning();
  await logActivity(tx, ctx, {
    verb: 'job_type.created',
    entityType: 'job_type',
    entityId: row!.id,
    after: { code, name },
  });
  return row!;
}, 1);

export const createJobType = scoped(async function createJobType(
  ctx: DomainContext,
  input: JobTypeInput,
): Promise<JobTypeDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => toJobTypeDTO(await insertJobType(tx, ctx, input), access));
});

export const updateJobType = scoped(async function updateJobType(
  ctx: DomainContext,
  jobTypeId: string,
  patch: Partial<JobTypeInput> & { archived?: boolean },
): Promise<JobTypeDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const before = await getJobTypeRow(ctx, jobTypeId, tx);
    if (patch.archived && before.isBuiltin)
      throw conflict('The General job type is built in and cannot be archived.');
    const values = defined({
      code: patch.code === undefined || before.isBuiltin ? undefined : (cleanText(patch.code) ?? before.code),
      name: patch.name === undefined ? undefined : (cleanText(patch.name) ?? before.name),
      unitLabel: patch.unitLabel === undefined ? undefined : (cleanText(patch.unitLabel) ?? 'units'),
      defaultPricingModel: patch.defaultPricingModel,
      defaultLaborClassId: patch.defaultLaborClassId,
      defaultStandardUph: patch.defaultStandardUph,
      targetMarginBp: patch.targetMarginBp,
      color: patch.color,
      icon: patch.icon,
      position: patch.position,
      archivedAt: patch.archived === undefined ? undefined : patch.archived ? new Date() : null,
    });
    const change = diff(before as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (!change) return toJobTypeDTO(before, access);
    const [row] = await tx
      .update(jobTypes)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(jobTypes.id, before.id))
      .returning();
    await logActivity(tx, ctx, {
      verb: 'job_type.updated',
      entityType: 'job_type',
      entityId: before.id,
      ...change,
    });
    if ('targetMarginBp' in change.after || 'defaultStandardUph' in change.after) {
      const jobs = await rows<{ id: string }>(
        tx,
        sql`SELECT id FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND job_type_id = ${before.id}`,
      );
      const touched = newTouched();
      for (const job of jobs) touched.jobIds.add(job.id);
      await finishWrite(tx, ctx, touched);
    }
    return toJobTypeDTO(row!, access);
  });
});

export const deleteJobType = scoped(async function deleteJobType(
  ctx: DomainContext,
  jobTypeId: string,
): Promise<void> {
  await requirePulse(ctx, 'job:manage');
  await inTx(async (tx) => {
    const before = await getJobTypeRow(ctx, jobTypeId, tx);
    if (before.isBuiltin) throw conflict('The General job type is built in and cannot be deleted.');
    const [used] = await rows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND job_type_id = ${jobTypeId} AND deleted_at IS NULL`,
    );
    if ((used?.n ?? 0) > 0)
      throw conflict('Jobs still use this job type. Archive it instead, or move the jobs to another type.');
    await softDeleteRow(tx, ctx.orgId, 'job_types', jobTypeId, 'That job type');
    await logActivity(tx, ctx, {
      verb: 'job_type.deleted',
      entityType: 'job_type',
      entityId: jobTypeId,
      before: { code: before.code, name: before.name },
    });
  });
});

/* ---------------------------------------------------------------- items */

type ItemRow = typeof items.$inferSelect;
export function toItemDTO(row: ItemRow, access: Money): ItemDTO {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    uom: row.uom,
    unitCost: hideUnless(access.seesMoney, row.unitCost),
    suppliedBy: row.suppliedBy as PartsOwnerValue | null,
    clientId: row.clientId,
    wmsProductId: row.wmsProductId,
    version: row.version,
    moneyHidden: !access.seesMoney,
  };
}

export const listItems = scoped(async function listItems(
  ctx: DomainContext,
  options: { q?: string | null; clientId?: string | null; limit?: number } = {},
): Promise<ItemDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  const q = cleanText(options.q)
    ?.toLowerCase()
    .replace(/[%_\\]/g, '');
  const found = await db
    .select()
    .from(items)
    .where(
      and(
        eq(items.orgId, ctx.orgId),
        isNull(items.deletedAt),
        options.clientId
          ? sql`(${items.clientId} = ${options.clientId} or ${items.clientId} is null)`
          : undefined,
        q ? sql`(lower(${items.sku}) like ${`${q}%`} or lower(${items.name}) like ${`%${q}%`})` : undefined,
      ),
    )
    .orderBy(sql`lower(${items.sku})`)
    .limit(Math.min(options.limit ?? 500, 2000));
  return found.map((row) => toItemDTO(row, access));
});

export interface ItemInput {
  sku: string;
  name: string;
  uom?: string;
  unitCost?: string;
  suppliedBy?: PartsOwnerValue | null;
  clientId?: string | null;
}

export const getItemRow = scoped(async function getItemRow(
  ctx: DomainContext,
  itemId: string,
  executor: Executor = db,
): Promise<ItemRow> {
  const [row] = isUuid(itemId)
    ? await executor
        .select()
        .from(items)
        .where(and(eq(items.orgId, ctx.orgId), eq(items.id, itemId), isNull(items.deletedAt)))
    : [];
  if (!row) throw notFound('That item');
  return row;
});

export const insertItem = scoped(async function insertItem(
  tx: Executor,
  ctx: DomainContext,
  input: ItemInput,
): Promise<ItemRow> {
  const sku = cleanText(input.sku);
  const name = cleanText(input.name) ?? sku;
  if (!sku || !name) throw invalid('Give the item a SKU.', { sku: 'Give the item a SKU.' });
  const [row] = await tx
    .insert(items)
    .values({
      orgId: ctx.orgId,
      sku,
      name,
      uom: unitCode(cleanText(input.uom) ?? 'each'),
      unitCost: input.unitCost ?? '0',
      costUpdatedAt: new Date(),
      suppliedBy: input.suppliedBy ?? null,
      clientId: input.clientId ?? null,
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning();
  await logActivity(tx, ctx, {
    verb: 'item.created',
    entityType: 'item',
    entityId: row!.id,
    after: { sku, name },
  });
  return row!;
}, 1);

export const createItem = scoped(async function createItem(
  ctx: DomainContext,
  input: ItemInput,
): Promise<ItemDTO> {
  const access = await requirePulse(ctx, 'cost:manage');
  return inTx(async (tx) => toItemDTO(await insertItem(tx, ctx, input), access));
});

export const updateItem = scoped(async function updateItem(
  ctx: DomainContext,
  itemId: string,
  patch: Partial<ItemInput>,
  version?: number | null,
): Promise<ItemDTO> {
  const access = await requirePulse(ctx, 'cost:manage');
  return inTx(async (tx) => {
    const before = await getItemRow(ctx, itemId, tx);
    assertVersion(before.version, version);
    const values = defined({
      sku: patch.sku === undefined ? undefined : (cleanText(patch.sku) ?? before.sku),
      name: patch.name === undefined ? undefined : (cleanText(patch.name) ?? before.name),
      uom: patch.uom === undefined ? undefined : unitCode(cleanText(patch.uom) ?? 'each'),
      unitCost: patch.unitCost,
      suppliedBy: patch.suppliedBy,
      clientId: patch.clientId,
    });
    const change = diff(before as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (!change) return toItemDTO(before, access);
    const [row] = await tx
      .update(items)
      .set({
        ...values,
        ...('unitCost' in change.after ? { costUpdatedAt: new Date() } : {}),
        version: bump,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(eq(items.id, before.id))
      .returning();
    await logActivity(tx, ctx, { verb: 'item.updated', entityType: 'item', entityId: before.id, ...change });
    if ('suppliedBy' in change.after) {
      // Who buys the part changed: open usage rows that inherit it are restamped (SPEC 4.17).
      await restampUsage(tx, ctx.orgId, sql`src.item_id = ${before.id}`);
      const used = await rows<{ job_id: string; site_id: string; d: string }>(
        tx,
        sql`SELECT DISTINCT job_id, site_id, to_char(usage_date, 'YYYY-MM-DD') AS d FROM pulse.material_usage WHERE org_id = ${ctx.orgId} AND item_id = ${before.id} AND deleted_at IS NULL`,
      );
      const touched = newTouched();
      for (const use of used) {
        touched.jobIds.add(use.job_id);
      }
      await finishWrite(tx, ctx, touched);
    }
    return toItemDTO(row!, access);
  });
});

export const deleteItem = scoped(async function deleteItem(
  ctx: DomainContext,
  itemId: string,
): Promise<void> {
  await requirePulse(ctx, 'cost:manage');
  await inTx(async (tx) => {
    const before = await getItemRow(ctx, itemId, tx);
    await softDeleteRow(tx, ctx.orgId, 'items', itemId, 'That item');
    await logActivity(tx, ctx, {
      verb: 'item.deleted',
      entityType: 'item',
      entityId: itemId,
      before: { sku: before.sku, name: before.name },
    });
  });
});

/* ---------------------------------------------------------------- extra services (VAS catalog) */

type ServiceRow = typeof vasServices.$inferSelect;
export function toVasServiceDTO(row: ServiceRow, access: Money): VasServiceDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    unitLabel: row.unitLabel,
    billing: row.billing as VasBilling,
    defaultPrice: hideUnless(access.seesMoney, row.defaultPrice),
    defaultCostPerUnit: hideUnless(access.seesMoney, row.defaultCostPerUnit),
    standardUph: row.standardUph,
    defaultLaborClassId: row.defaultLaborClassId,
    wmsVasTypeId: row.wmsVasTypeId,
    color: row.color,
    active: row.active,
    version: row.version,
    moneyHidden: !access.seesMoney,
  };
}

export const listVasServices = scoped(async function listVasServices(
  ctx: DomainContext,
  options: { includeInactive?: boolean } = {},
): Promise<VasServiceDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  const found = await db
    .select()
    .from(vasServices)
    .where(
      and(
        eq(vasServices.orgId, ctx.orgId),
        isNull(vasServices.deletedAt),
        options.includeInactive ? undefined : eq(vasServices.active, true),
      ),
    )
    .orderBy(sql`lower(${vasServices.name})`);
  const codes = await nativeCodes(
    db,
    ctx.orgId,
    'service',
    found.map((r) => r.id),
  );
  return found.map((row) => ({ ...toVasServiceDTO(row, access), sharedCode: codes.get(row.id) ?? null }));
});

export const getVasServiceRow = scoped(async function getVasServiceRow(
  ctx: DomainContext,
  serviceId: string,
  executor: Executor = db,
): Promise<ServiceRow> {
  const [row] = isUuid(serviceId)
    ? await executor
        .select()
        .from(vasServices)
        .where(
          and(eq(vasServices.orgId, ctx.orgId), eq(vasServices.id, serviceId), isNull(vasServices.deletedAt)),
        )
    : [];
  if (!row) throw notFound('That service');
  return row;
});

export const getVasService = scoped(async function getVasService(
  ctx: DomainContext,
  serviceId: string,
): Promise<VasServiceDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  const row = await getVasServiceRow(ctx, serviceId);
  return {
    ...toVasServiceDTO(row, access),
    sharedCode: (await nativeCodes(db, ctx.orgId, 'service', [row.id])).get(row.id) ?? null,
  };
});

export interface VasServiceInput {
  sharedCode?: string | null;
  previousSharedCode?: string | null;
  code?: string | null;
  name: string;
  unitLabel?: string;
  billing?: VasBilling;
  defaultPrice?: string | null;
  defaultCostPerUnit?: string | null;
  standardUph?: string | null;
  defaultLaborClassId?: string | null;
  color?: string | null;
  active?: boolean;
}

export const insertVasService = scoped(async function insertVasService(
  tx: Executor,
  ctx: DomainContext,
  input: VasServiceInput,
): Promise<ServiceRow> {
  const name = cleanText(input.name);
  if (!name) throw invalid('Give the service a name.', { name: 'Give the service a name.' });
  const code = cleanText(input.code) ?? (await freeCode(tx, ctx.orgId, 'vas_services', codeFromName(name)));
  const [row] = await tx
    .insert(vasServices)
    .values({
      orgId: ctx.orgId,
      code,
      name,
      unitLabel: cleanText(input.unitLabel) ?? 'units',
      billing: input.billing ?? 'per_unit',
      defaultPrice: input.defaultPrice ?? null,
      defaultCostPerUnit: input.defaultCostPerUnit ?? null,
      standardUph: input.standardUph ?? null,
      defaultLaborClassId: input.defaultLaborClassId ?? null,
      color: input.color ?? null,
      active: input.active ?? true,
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning();
  if (input.sharedCode && !(await setNativeCode(tx, ctx, 'service', row!.id, input.sharedCode, null)))
    throw invalid('Check the shared service code.');
  await logActivity(tx, ctx, {
    verb: 'service.created',
    entityType: 'service',
    entityId: row!.id,
    after: { code, name },
  });
  return row!;
}, 1);

export const createVasService = scoped(async function createVasService(
  ctx: DomainContext,
  input: VasServiceInput,
): Promise<VasServiceDTO> {
  const access = await requirePulse(ctx, 'vas:manage');
  return inTx(async (tx) => {
    const row = await insertVasService(tx, ctx, input);
    return { ...toVasServiceDTO(row, access), sharedCode: input.sharedCode?.trim().toUpperCase() || null };
  });
});

export const updateVasService = scoped(async function updateVasService(
  ctx: DomainContext,
  serviceId: string,
  patch: Partial<VasServiceInput>,
  version?: number | null,
): Promise<VasServiceDTO> {
  const access = await requirePulse(ctx, 'vas:manage');
  return inTx(async (tx) => {
    const before = await getVasServiceRow(ctx, serviceId, tx);
    assertVersion(before.version, version);
    const values = defined({
      code: patch.code === undefined ? undefined : (cleanText(patch.code) ?? before.code),
      name: patch.name === undefined ? undefined : (cleanText(patch.name) ?? before.name),
      unitLabel: patch.unitLabel === undefined ? undefined : (cleanText(patch.unitLabel) ?? 'units'),
      billing: patch.billing,
      defaultPrice: patch.defaultPrice,
      defaultCostPerUnit: patch.defaultCostPerUnit,
      standardUph: patch.standardUph,
      defaultLaborClassId: patch.defaultLaborClassId,
      color: patch.color,
      active: patch.active,
    });
    const change = diff(before as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (
      patch.sharedCode !== undefined &&
      !(await setNativeCode(
        tx,
        ctx,
        'service',
        before.id,
        patch.sharedCode,
        patch.previousSharedCode ?? null,
      ))
    )
      throw invalid('Check the shared service code or refresh this service.');
    if (!change && patch.sharedCode === undefined) return toVasServiceDTO(before, access);
    const [row] = await tx
      .update(vasServices)
      .set({ ...values, version: bump, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(vasServices.id, before.id))
      .returning();
    await logActivity(tx, ctx, {
      verb: 'service.updated',
      entityType: 'service',
      entityId: before.id,
      ...(change ?? {
        before: { sharedCode: patch.previousSharedCode ?? null },
        after: { sharedCode: patch.sharedCode },
      }),
    });
    return {
      ...toVasServiceDTO(row!, access),
      sharedCode: (await nativeCodes(tx, ctx.orgId, 'service', [before.id])).get(before.id) ?? null,
    };
  });
});

export const deleteVasService = scoped(async function deleteVasService(
  ctx: DomainContext,
  serviceId: string,
): Promise<void> {
  await requirePulse(ctx, 'vas:manage');
  await inTx(async (tx) => {
    const before = await getVasServiceRow(ctx, serviceId, tx);
    const [used] = await rows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM pulse.vas_entries WHERE org_id = ${ctx.orgId} AND vas_service_id = ${serviceId} AND deleted_at IS NULL`,
    );
    if ((used?.n ?? 0) > 0)
      throw conflict('This service has entries. Turn it off instead, so its history stays.');
    await softDeleteRow(tx, ctx.orgId, 'vas_services', serviceId, 'That service');
    await logActivity(tx, ctx, {
      verb: 'service.deleted',
      entityType: 'service',
      entityId: serviceId,
      before: { code: before.code, name: before.name },
    });
  });
});

/** Brings a deleted extra service back (the Undo of a delete). Added by the profit team. */
export const restoreVasService = scoped(async function restoreVasService(
  ctx: DomainContext,
  serviceId: string,
): Promise<VasServiceDTO> {
  const access = await requirePulse(ctx, 'vas:manage');
  return inTx(async (tx) => {
    await restoreRow(tx, ctx.orgId, 'vas_services', serviceId, 'That service');
    await logActivity(tx, ctx, { verb: 'service.restored', entityType: 'service', entityId: serviceId });
    return toVasServiceDTO(await getVasServiceRow(ctx, serviceId, tx), access);
  });
});
