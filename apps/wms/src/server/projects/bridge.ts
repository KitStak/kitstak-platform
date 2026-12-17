/**
 * KitStak Projects inside the WMS: the "Project tasks" panel on shipment order and work order
 * pages, "Create task" from a record, and status events (order shipped…) that Projects
 * automations react to. Everything goes through @kitstak/pm-bridge on the WMS's own database
 * handle (one shared Postgres). The WMS is single-tenant: it acts for the platform org.
 *
 * Degrades quietly: no `projects` entitlement, no pm schema (PGlite tests, standalone installs)
 * or a non-member user all read as `available: false`; status events never throw.
 *
 * The sibling rule (CR-4, F-127): the task panel, the client's projects and the kit's programs are
 * reads, so a view only Projects still shows them, read only (`readOnly`: no "Create task", no
 * unlink). The project and people pickers, creating a task and unlinking one are writes into
 * Projects and need it at full access.
 */
import { integration, WMS_PROVIDERS } from '@kitstak/capabilities/registry';
import { eq, or } from 'drizzle-orm';
import {
  createTaskFromExternal,
  emitRecordStatusChange,
  isBridgeError,
  listLinkedWork,
  listOrgPeople,
  listProgramsForKit,
  listWritableProjects,
  pmAvailability,
  removeLink,
  rowsOf,
  type BridgeExecutor,
  type BridgeLinkSnapshot,
  type BridgePerson,
  type BridgePriority,
  type BridgeTask,
  type KitProgram,
  type LinkedWork,
  type WritableProject,
} from '@kitstak/pm-bridge';
import type { SiblingUse } from '@kitstak/entitlements';
import { sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { AppError, notFoundError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { orgIdForDb } from '@/server/tenancy/registry';
import { warehouseOrgId } from '@/server/auth/credentials';
import { wmsSiblingLevel } from '@/server/auth/entitlements';
import { assertInScope } from '@/server/auth/scope';
import * as schema from '@/server/db/schema';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';

export type WmsRecordType = 'wms_order' | 'wms_work_order' | 'wms_receipt' | 'wms_count';

export interface RecordProjectsDto {
  readonly available: boolean;
  /** `view_only`: Projects is view only, so a write into it is refused (reads still show). */
  readonly reason: 'not_licensed' | 'not_installed' | 'not_member' | 'view_only' | null;
  /** True when Projects is view only: the work shows, with no create or unlink. */
  readonly readOnly: boolean;
  readonly projectsUrl: string;
  readonly target: BridgeLinkSnapshot | null;
  readonly work: LinkedWork;
}

export interface ProjectOptionsDto {
  readonly projects: readonly WritableProject[];
  readonly people: readonly BridgePerson[];
}

export interface CreateRecordTaskInput {
  readonly projectId: string;
  readonly title: string;
  readonly description?: string | null;
  readonly statusId?: string | null;
  readonly priority?: BridgePriority;
  readonly assigneeId?: string | null;
  readonly dueDate?: string | null;
}

const EMPTY: LinkedWork = { projects: [], tasks: [], openTasks: 0 };
const ORG_TTL_MS = 5 * 60_000;

const bridgeDb = (db: AppDb) => db as unknown as BridgeExecutor;

export function projectsUrl(): string {
  return resolveAppOrigin('projects', process.env.NEXT_PUBLIC_PROJECTS_URL, buildAppOriginOptions());
}

/** The org owning this handle's warehouse (one separate warehouse per organization). */
async function platformOrgId(db: AppDb): Promise<string | null> {
  try {
    return await warehouseOrgId(db);
  } catch {
    return null;
  }
}

async function isMember(db: AppDb, orgId: string, userId: string): Promise<boolean> {
  const rows = rowsOf<{ ok: boolean }>(
    await db.execute(sql`select exists (select 1 from core.member where organization_id = ${orgId}::uuid and user_id = ${userId}::uuid
                          and lower(role) !~ '(^|,)[[:space:]]*deactivated:') as ok`),
  );
  return rows[0]?.ok === true;
}

interface Availability {
  readonly reason: RecordProjectsDto['reason'];
  readonly orgId: string | null;
  /** Projects is view only and `use` is `read`: show, never write. */
  readonly readOnly: boolean;
}

/**
 * Why Projects can't be used from this install/user right now for `use` (null = it can). The
 * default is `write`, full access only; only a display read passes `read` (CR-4).
 */
async function unavailable(db: AppDb, auth: AuthContext, use: SiblingUse = 'write'): Promise<Availability> {
  if (!(await pmAvailability(bridgeDb(db))).installed)
    return { reason: 'not_installed', orgId: null, readOnly: false };
  const orgId = await platformOrgId(db);
  if (!orgId) return { reason: 'not_installed', orgId: null, readOnly: false };
  const level = await wmsSiblingLevel(db, orgId, ...integration(WMS_PROVIDERS.tasks, use));
  if (level === 'off') {
    // A write refused only because Projects is view only says so, not "not in your plan".
    const viewOnly =
      use !== 'read' &&
      (await wmsSiblingLevel(db, orgId, ...integration(WMS_PROVIDERS.tasks, 'read'))) === 'read_only';
    return { reason: viewOnly ? 'view_only' : 'not_licensed', orgId, readOnly: false };
  }
  if (!(await isMember(db, orgId, auth.user.id))) return { reason: 'not_member', orgId, readOnly: false };
  return { reason: null, orgId, readOnly: level === 'read_only' };
}

/** The record as a link snapshot (scope-checked). Title/status match what Projects resolves. */
async function snapshot(
  db: AppDb,
  auth: AuthContext,
  type: WmsRecordType,
  idOrCode: string,
  origin: string,
): Promise<BridgeLinkSnapshot> {
  if (type === 'wms_order') {
    const t = schema.shipmentOrders;
    const [row] = await db
      .select({
        id: t.id,
        code: t.code,
        status: t.status,
        customerName: t.customerName,
        storeName: t.storeName,
        warehouseId: t.warehouseId,
        clientId: t.clientId,
        deletedAt: t.deletedAt,
      })
      .from(t)
      .where(or(eq(t.id, idOrCode), eq(t.code, idOrCode)))
      .limit(1);
    if (!row || row.deletedAt) throw notFoundError('Shipment order');
    assertInScope(auth.scope, row, 'Shipment order');
    const label = row.customerName?.trim() || row.storeName || 'Order';
    return {
      type,
      id: row.id,
      title: `${row.code} · ${label}`,
      status: row.status,
      url: `${origin}/orders/${encodeURIComponent(row.id)}`,
      meta: { code: row.code },
    };
  }
  if (type === 'wms_receipt') {
    const t = schema.purchaseOrders;
    const [row] = await db
      .select({ id: t.id, code: t.code, status: t.status, warehouseId: t.warehouseId, clientId: t.clientId })
      .from(t)
      .where(or(eq(t.id, idOrCode), eq(t.code, idOrCode)))
      .limit(1);
    if (!row) throw notFoundError('Purchase order');
    assertInScope(auth.scope, row, 'Purchase order');
    // Same title Projects resolves for a receipt link (apps/projects server/integrations/wms.ts).
    return {
      type,
      id: row.id,
      title: `${row.code} · Purchase order`,
      status: row.status,
      url: `${origin}/receiving/${encodeURIComponent(row.id)}`,
      meta: { code: row.code },
    };
  }
  if (type === 'wms_count') {
    const t = schema.countPlans;
    const [row] = await db
      .select({
        id: t.id,
        code: t.code,
        status: t.status,
        description: t.description,
        warehouseId: t.warehouseId,
      })
      .from(t)
      .where(or(eq(t.id, idOrCode), eq(t.code, idOrCode)))
      .limit(1);
    if (!row) throw notFoundError('Cycle count');
    assertInScope(auth.scope, row, 'Cycle count');
    return {
      type,
      id: row.id,
      title: `${row.code} · ${row.description?.trim() || 'Cycle count'}`,
      status: row.status,
      url: `${origin}/counts/${encodeURIComponent(row.id)}`,
      meta: { code: row.code },
    };
  }
  const t = schema.workOrders;
  const [row] = await db
    .select({
      id: t.id,
      code: t.code,
      status: t.status,
      type: t.type,
      warehouseId: t.warehouseId,
      clientId: t.clientId,
    })
    .from(t)
    .where(or(eq(t.id, idOrCode), eq(t.code, idOrCode)))
    .limit(1);
  if (!row) throw notFoundError('Work order');
  assertInScope(auth.scope, row, 'Work order');
  return {
    type,
    id: row.id,
    title: `${row.code} · ${row.type?.trim() || 'Work order'}`,
    status: row.status,
    url: `${origin}/work-orders/${encodeURIComponent(row.id)}`,
    meta: { code: row.code },
  };
}

function rethrow(error: unknown): never {
  if (isBridgeError(error)) {
    if (error.code === 'NOT_FOUND') throw new AppError('NOT_FOUND', error.message);
    if (error.code === 'FORBIDDEN') throw new AppError('FORBIDDEN', error.message);
    if (error.code === 'UNAVAILABLE') throw new AppError('INVALID_STATE', error.message);
    throw new AppError('VALIDATION', error.message, {
      fieldErrors: Object.fromEntries(
        Object.entries(error.fields ?? {}).map(([field, message]) => [field, [message]]),
      ),
    });
  }
  throw error;
}

export async function getRecordProjects(
  db: AppDb,
  auth: AuthContext,
  type: WmsRecordType,
  id: string,
  origin: string,
): Promise<RecordProjectsDto> {
  const target = await snapshot(db, auth, type, id, origin);
  // The panel is a read: a view only Projects still shows the linked work (CR-4, F-127).
  const { reason, orgId, readOnly } = await unavailable(db, auth, 'read');
  const base = { projectsUrl: projectsUrl() };
  if (reason || !orgId)
    return { ...base, available: false, reason, readOnly: false, target: null, work: EMPTY };
  const work = await listLinkedWork(
    bridgeDb(db),
    { orgId, userId: auth.user.id },
    [{ type, id: target.id }],
    base,
  );
  return { ...base, available: true, reason: null, readOnly, target, work };
}

/** The project and people pickers of "Create task": a write, so Projects at full access only. */
export async function getProjectOptions(db: AppDb, auth: AuthContext): Promise<ProjectOptionsDto> {
  const { reason, orgId } = await unavailable(db, auth);
  if (reason || !orgId) return { projects: [], people: [] };
  const [projects, people] = await Promise.all([
    listWritableProjects(bridgeDb(db), { orgId, userId: auth.user.id }, { limit: 100 }),
    listOrgPeople(bridgeDb(db), orgId),
  ]);
  return { projects, people };
}

async function requireOrg(db: AppDb, auth: AuthContext): Promise<string> {
  const { reason, orgId } = await unavailable(db, auth);
  if (reason === 'not_licensed')
    throw new AppError(
      'ENTITLEMENT_MISSING',
      'KitStak Projects isn’t part of your plan yet. Add it in Portal billing.',
    );
  if (reason === 'view_only')
    throw new AppError(
      'INVALID_STATE',
      'KitStak Projects is view only right now, so nothing can be added or unlinked there. Pick a plan in the Portal to make changes.',
    );
  if (reason === 'not_member')
    throw new AppError(
      'FORBIDDEN',
      'You’re not a member of the KitStak workspace in Projects. Ask an admin to invite you.',
    );
  if (reason || !orgId)
    throw new AppError('INVALID_STATE', 'KitStak Projects isn’t set up for this install yet.');
  return orgId;
}

export async function createRecordTask(
  db: AppDb,
  auth: AuthContext,
  type: WmsRecordType,
  id: string,
  origin: string,
  input: CreateRecordTaskInput,
): Promise<BridgeTask> {
  const link = await snapshot(db, auth, type, id, origin);
  const orgId = await requireOrg(db, auth);
  try {
    const created = await createTaskFromExternal(
      bridgeDb(db),
      { orgId, userId: auth.user.id },
      { ...input, link, source: 'wms' },
      { projectsUrl: projectsUrl() },
    );
    return created.task;
  } catch (error) {
    rethrow(error);
  }
}

export async function unlinkRecordWork(
  db: AppDb,
  auth: AuthContext,
  type: WmsRecordType,
  id: string,
  origin: string,
  linkId: string,
): Promise<void> {
  const target = await snapshot(db, auth, type, id, origin);
  const orgId = await requireOrg(db, auth);
  const rows = rowsOf<{ target_type: string; target_id: string }>(
    await db.execute(
      sql`select target_type, target_id from pm.integration_links where id = ${linkId}::uuid and org_id = ${orgId}::uuid`,
    ),
  );
  if (!rows[0] || rows[0].target_type !== type || rows[0].target_id !== target.id)
    throw new AppError('NOT_FOUND', 'That link no longer exists.');
  try {
    await removeLink(bridgeDb(db), { orgId, userId: auth.user.id }, linkId);
  } catch (error) {
    rethrow(error);
  }
}

const ENTITY_TARGETS: Readonly<Record<string, 'wms_order' | 'wms_work_order' | 'wms_receipt' | 'wms_count'>> =
  {
    shipment_order: 'wms_order',
    work_order: 'wms_work_order',
    purchase_order: 'wms_receipt',
    count_plan: 'wms_count',
  };

let pmInstalled: { readonly value: boolean; readonly at: number } | null = null;

/**
 * Automation hook (called from the change log): a shipment order / work order / receipt /
 * count changed status. Refreshes the cached status on Projects links and queues an event
 * ("When the linked order ships…"). Runs inside the caller's transaction via a savepoint.
 */
export async function notifyProjectsOfStatusChange(
  db: AppDb,
  change: {
    readonly entityType: string;
    readonly entityId: string;
    readonly before: unknown;
    readonly after: unknown;
    readonly userId: string | null;
  },
): Promise<void> {
  const type = ENTITY_TARGETS[change.entityType];
  if (!type || typeof change.after !== 'string' || change.after === change.before) return;
  if (!pmInstalled || Date.now() - pmInstalled.at > ORG_TTL_MS) {
    pmInstalled = { value: (await pmAvailability(bridgeDb(db), true)).installed, at: Date.now() };
  }
  if (!pmInstalled.value) return;
  // A change hook must never provision a platform organization. Unregistered
  // schemas have no destination. Actual publication errors still abort the write.
  const orgId = await orgIdForDb(db);
  if (!orgId) return;
  // T-23 now queues the note in Core. D5 holds it for a view-only sibling. OR-101's full-access
  // check runs at delivery, before any destination write. A failed check must abort publication.
  if ((await wmsSiblingLevel(db, orgId, ...integration(WMS_PROVIDERS.tasks, 'read'), 'throw')) === 'off')
    return;
  await emitRecordStatusChange(bridgeDb(db), {
    orgId,
    source: 'wms',
    target: { type, id: change.entityId },
    status: change.after,
    previousStatus: typeof change.before === 'string' ? change.before : undefined,
    actorId: change.userId,
  });
}

/** Public origin of this WMS (deep links stored on Projects links). */
export function wmsOrigin(request: Request): string {
  const configured =
    process.env.NEXT_PUBLIC_WMS_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL;
  return (configured || new URL(request.url).origin).replace(/\/+$/, '');
}

export interface ClientProjectsDto {
  readonly available: boolean;
  /** True when Projects is view only: the projects show, with no "Start a project". */
  readonly readOnly: boolean;
  readonly projectsUrl: string;
  readonly projects: LinkedWork['projects'];
  readonly openTasks: number;
  /** Projects list filtered to this customer. */
  readonly filteredUrl: string;
}

/**
 * KitStak Projects health for a WMS client: the projects serving the shared core customer
 * (WMS client ids are the core.customers ids) with their health and progress. Fails soft.
 */
export async function getClientProjects(
  db: AppDb,
  auth: AuthContext,
  clientId: string,
): Promise<ClientProjectsDto> {
  const base = projectsUrl();
  const filteredUrl = `${base}/projects?customer=${encodeURIComponent(clientId)}`;
  // A read: a view only Projects still shows the client's projects (CR-4, F-127).
  const { reason, orgId, readOnly } = await unavailable(db, auth, 'read');
  if (reason || !orgId)
    return { available: false, readOnly: false, projectsUrl: base, projects: [], openTasks: 0, filteredUrl };
  const work = await listLinkedWork(
    bridgeDb(db),
    { orgId, userId: auth.user.id },
    [{ type: 'core_customer', id: clientId }],
    { projectsUrl: base },
  );
  return {
    available: true,
    readOnly,
    projectsUrl: base,
    projects: work.projects,
    openTasks: work.openTasks,
    filteredUrl,
  };
}

export interface ProductProgramsDto {
  /** Projects is licensed, installed (with Programs) and this person is in the workspace. */
  readonly available: boolean;
  readonly projectsUrl: string;
  readonly programs: readonly KitProgram[];
}

/**
 * "Programs using this kit" on a kit product (docs/programs/SPEC.md 6.3): the KitStak Projects
 * programs whose variants build this product, matched by its core item or its WMS id. Units
 * only, never money. Read only: planned builds never reserve stock or make work orders.
 */
export async function getProductPrograms(
  db: AppDb,
  auth: AuthContext,
  productId: string,
): Promise<ProductProgramsDto> {
  const base = projectsUrl();
  const hidden: ProductProgramsDto = { available: false, projectsUrl: base, programs: [] };
  const t = schema.products;
  const [product] = await db
    .select({ id: t.id, coreItemId: t.coreItemId, clientId: t.clientId })
    .from(t)
    .where(eq(t.id, productId))
    .limit(1);
  if (!product) throw notFoundError('Product');
  assertInScope(auth.scope, product, 'Product');
  // Programs using the kit are a read with no actions: a view only Projects still shows them.
  const { reason, orgId } = await unavailable(db, auth, 'read');
  if (reason || !orgId) return hidden;
  const result = await listProgramsForKit(
    bridgeDb(db),
    { orgId, userId: auth.user.id },
    { coreItemId: product.coreItemId, wmsProductId: product.id },
    { projectsUrl: base },
  );
  if (!result.available) return hidden;
  return { available: true, projectsUrl: base, programs: result.programs };
}
