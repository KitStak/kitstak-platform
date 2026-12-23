/**
 * Printouts & Labels repository (M14): type cards with correct counts, per-type template grid,
 * create / edit (5-step wizard incl. the designer layout and client access), duplicate, delete
 * (the default template is protected), the print-modal template list and the live preview.
 */
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { modifiedMessage } from '@/lib/change-log-text';
import { asc } from '@/server/db/order';
import type { AppDb } from '@/server/api/db';
import { withWriteTx } from '@/server/db/sql';
import { AppError, forbiddenError, notFoundError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { hasClient, scopedWhere, type Scope } from '@/server/auth/scope';
import * as s from '@/server/db/schema';
import { runBulk } from '@/server/domain/bulk';
import { messageSide } from '@/server/domain/change-log';
import type { BulkResult } from '@/server/domain/types';
import { fileStore } from '@/server/files';
import { PRINT_TYPES, getPrintType } from '@/server/print/catalog';
import { paginate } from '@/server/query/paginate';
import type { GridQuery } from '@/server/query/grid-query';
import {
  normalizeLayout,
  PRINTOUT_FIELDS,
  PRINTOUT_SEARCH_FIELDS,
  PRINTOUT_SORT_FIELDS,
  printoutOptionsSchema,
  templatesFor,
  typeTitle,
  type PrintoutLayout,
  type PrintoutSave,
  blockSummary,
} from '@/lib/grid-defs/admin/printouts';
import { getCompany, readCompanyLogo } from './company';
import {
  customBindableFields,
  recordsForPreview,
  renderLayoutPdf,
  renderLayoutZpl,
} from './printouts-render';
import { getBranding } from './apps-branding';
import { labelDocRecords } from '@/server/print/label-records';
import {
  pdfOutput,
  printRequestSchema,
  zplOutput,
  type PrintOutput,
  type PrintRequest,
} from '@/server/print/types';

/** Custom Branding on printouts: heading accent and logo on/off (identity when the app is inactive). */
async function branded(
  db: AppDb,
  layout: PrintoutLayout,
): Promise<{ layout: PrintoutLayout; showLogo: boolean; accent: string | null }> {
  const b = await getBranding(db);
  if (!b) return { layout, showLogo: true, accent: null };
  return {
    layout: b.printoutAccent ? { ...layout, accentColor: b.accentColor } : layout,
    showLogo: b.logoOnPrintouts,
    accent: b.printoutAccent ? b.accentColor : null,
  };
}
import {
  assertFound,
  assertVersion,
  changeLogResult,
  compileGrid,
  domainCtxOf,
  duplicateError,
  logCreate,
  logDelete,
  logUpdate,
  qc,
  type Actor,
  type changeLogPageSchema,
  type GridBinding,
} from './users-shared';

const p = s.printoutTemplates;
export const PRINTOUT_ENTITY = 'printout_template';
/** The change log field that lists the customers a template is open to, by name. */
const CLIENT_ACCESS_FIELD = 'clientAccess';
const ALL_CLIENTS = 'All clients';

const statusSql = sql<string>`CASE WHEN ${qc(p.isActive)} = true THEN 'Active' ELSE 'Passive' END`;
const createdByNameSql = sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${qc(p.createdBy)})`;
const clientCountSql = sql<number>`(SELECT COUNT(*) FROM printout_template_clients pc WHERE pc.template_id = ${qc(p.id)} AND pc.has_access = true)`;

const SQLS: Readonly<Record<string, SQL>> = {
  name: sql`${qc(p.name)}`,
  description: sql`${qc(p.description)}`,
  typeKey: sql`${qc(p.typeKey)}`,
  status: statusSql,
  printMode: sql`${qc(p.printMode)}`,
  printerType: sql`${qc(p.printerType)}`,
  isDefault: sql`${qc(p.isDefault)}`,
  createdAt: sql`${qc(p.createdAt)}`,
  updatedAt: sql`${qc(p.updatedAt)}`,
  createdByName: createdByNameSql,
};

const BINDING: GridBinding = {
  exprs: SQLS,
  fields: PRINTOUT_FIELDS,
  sortable: PRINTOUT_SORT_FIELDS,
  search: PRINTOUT_SEARCH_FIELDS,
  defaultSort: [
    { field: 'isDefault', dir: 'desc' },
    { field: 'name', dir: 'asc' },
  ],
  tiebreaker: p.id,
};

export interface PrintoutRow {
  readonly id: string;
  readonly typeKey: string;
  readonly typeName: string;
  readonly name: string;
  readonly description: string;
  readonly recordsPerPage: string;
  readonly printMode: string;
  readonly printerType: string;
  readonly status: 'Active' | 'Passive';
  readonly isActive: boolean;
  readonly isDefault: boolean;
  readonly allClients: boolean;
  readonly clientCount: number;
  /** The reader works for every client this template is open to, so may change, copy or delete it. */
  readonly editable: boolean;
  readonly baseTemplate: string;
  readonly createdAt: string;
  readonly createdByName: string | null;
  readonly updatedAt: string;
  readonly version: number;
}

/** The scope of code that already checked the person, such as the change log snapshot. */
const EVERY_CLIENT: Scope = { warehouseIds: [], clientIds: 'all' };

/** The access rows of the outer template row that are open, narrowed by `more`. */
const openToSql = (more: SQL): SQL => {
  const c = s.printoutTemplateClients;
  return sql`EXISTS (SELECT 1 FROM ${c} WHERE ${c.templateId} = ${qc(p.id)} AND ${c.hasAccess} = true AND ${more})`;
};
const ownClientSql = (ids: readonly string[]): SQL =>
  ids.length ? inArray(s.printoutTemplateClients.clientId, [...ids]) : sql`false`;

/** Template rows open to every client or to one in the scope. No filter for every client. */
const visibleSql = ({ clientIds }: Scope): SQL | undefined =>
  clientIds === 'all'
    ? undefined
    : sql`(${qc(p.allClients)} = true OR ${openToSql(ownClientSql(clientIds))})`;

/** True when every client the template is open to is in the scope, so the person may change it (F-172). */
const editableSql = ({ clientIds }: Scope): SQL<boolean> =>
  clientIds === 'all'
    ? sql<boolean>`true`
    : sql<boolean>`(${qc(p.allClients)} = false AND ${openToSql(ownClientSql(clientIds))} AND NOT ${openToSql(sql`NOT ${ownClientSql(clientIds)}`)})`;

const COLUMNS = {
  id: p.id,
  typeKey: p.typeKey,
  name: p.name,
  description: p.description,
  recordsPerPage: p.recordsPerPage,
  printMode: p.printMode,
  printerType: p.printerType,
  isActive: p.isActive,
  isDefault: p.isDefault,
  allClients: p.allClients,
  baseTemplate: p.baseTemplate,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
  version: p.version,
  status: statusSql,
  createdByName: createdByNameSql,
  clientCount: clientCountSql,
};

const columnsIn = (scope: Scope) => ({ ...COLUMNS, editable: editableSql(scope) });

const toRow = (r: Record<string, unknown>): PrintoutRow => ({
  ...(r as unknown as PrintoutRow),
  typeName: typeTitle(String(r.typeKey)),
  isActive: Boolean(r.isActive),
  isDefault: Boolean(r.isDefault),
  allClients: Boolean(r.allClients),
  editable: Boolean(r.editable),
});

/**
 * Every print type ships with a locked system default (Logiwa parity): it can be
 * duplicated and edited but not deleted/deactivated. Idempotent; runs on read so a new
 * tenant (or a DB seeded before defaults existed) always has something to print.
 */
export async function ensureDefaultPrintouts(db: AppDb): Promise<number> {
  const missingIn = async (q: AppDb) => {
    const have = new Set(
      (await q.select({ k: p.typeKey }).from(p).where(eq(p.isDefault, true))).map((r) => r.k),
    );
    return PRINT_TYPES.filter((t) => !have.has(t.key));
  };
  if (!(await missingIn(db)).length) return 0;
  // Runs on GET (no write lock): re-check under the app write lock so two first visits
  // cannot both insert the defaults (there is no unique index on type_key + is_default).
  return await withWriteTx(db, async (tx) => {
    const missing = await missingIn(tx);
    if (!missing.length) return 0;
    await tx.insert(p).values(
      missing.map((t) => ({
        typeKey: t.key,
        name: `${t.name} (Default)`,
        description: `System default ${t.name.toLowerCase()} template`,
        recordsPerPage: (t.category === 'labels'
          ? 'Single Record'
          : 'Multiple Records') as (typeof p.$inferInsert)['recordsPerPage'],
        printMode: (t.printerType === 'Label Printer'
          ? 'Direct Print'
          : 'PDF Preview') as (typeof p.$inferInsert)['printMode'],
        printerType: t.printerType,
        baseTemplate: t.renderer ?? t.key,
        layout: { ...normalizeLayout(t.key, null) },
        options: { useRetailerPackingList: false, groupBy: 'none', labelCopies: 1 },
        allClients: true,
        isActive: true,
        isDefault: true,
      })),
    );
    return missing.length;
  });
}

/** The print types, each with the number of templates this person may see. */
export async function printoutTypes(
  db: AppDb,
  scope: Scope,
): Promise<
  {
    key: string;
    name: string;
    category: string;
    beta: boolean;
    printerType: string;
    count: number;
    implemented: boolean;
  }[]
> {
  await ensureDefaultPrintouts(db);
  const counts = new Map(
    (
      await db
        .select({ k: p.typeKey, n: sql<number>`count(*)` })
        .from(p)
        .where(visibleSql(scope))
        .groupBy(p.typeKey)
    ).map((r) => [r.k, r.n]),
  );
  return PRINT_TYPES.map((t) => ({
    key: t.key,
    name: t.name,
    category: t.category,
    beta: Boolean(t.beta),
    printerType: t.printerType,
    count: counts.get(t.key) ?? 0,
    implemented: Boolean(t.renderer),
  }));
}

/** The template grid: only templates open to one of the person's clients (F-172). */
export async function listPrintouts(
  db: AppDb,
  scope: Scope,
  query: GridQuery,
  typeKey?: string,
): Promise<{ rows: PrintoutRow[]; total: number }> {
  await ensureDefaultPrintouts(db);
  const grid = compileGrid(BINDING, query, [typeKey ? eq(p.typeKey, typeKey) : undefined, visibleSql(scope)]);
  const result = await paginate(
    db
      .select(columnsIn(scope))
      .from(p)
      .where(grid.where)
      .orderBy(...grid.orderBy)
      .$dynamic(),
    async () =>
      (
        await db
          .select({ n: sql<number>`count(*)` })
          .from(p)
          .where(grid.where)
          .limit(1)
      )[0]?.n ?? 0,
    { page: query.page, pageSize: query.pageSize },
  );
  return { rows: (result.rows as Record<string, unknown>[]).map(toRow), total: result.total };
}

export interface PrintoutDetail extends PrintoutRow {
  readonly layout: PrintoutLayout;
  readonly options: {
    useRetailerPackingList: boolean;
    groupBy: 'none' | 'location' | 'sku' | 'zone';
    labelCopies: number;
  };
  readonly clientIds: readonly string[];
}

export async function loadPrintout(db: AppDb, id: string): Promise<typeof p.$inferSelect> {
  return assertFound((await db.select().from(p).where(eq(p.id, id)).limit(1))[0], 'Printout');
}

/** One template, 404 unless it is open to one of the person's clients. `clientIds` holds only theirs. */
export async function getPrintout(db: AppDb, scope: Scope, id: string): Promise<PrintoutDetail> {
  const row = assertFound(
    (
      await db
        .select({ ...columnsIn(scope), layout: p.layout, options: p.options })
        .from(p)
        .where(and(eq(p.id, id), visibleSql(scope)))
        .limit(1)
    )[0],
    'Printout',
  );
  const clientIds = (
    await db
      .select({ id: s.printoutTemplateClients.clientId })
      .from(s.printoutTemplateClients)
      .where(and(eq(s.printoutTemplateClients.templateId, id), eq(s.printoutTemplateClients.hasAccess, true)))
  )
    .map((r) => r.id)
    .filter((clientId) => hasClient(scope, clientId));
  const opts = printoutOptionsSchema.safeParse(row.options ?? {});
  return {
    ...toRow(row as Record<string, unknown>),
    layout: normalizeLayout(row.typeKey, row.layout),
    options: opts.success ? opts.data : printoutOptionsSchema.parse({}),
    clientIds,
  };
}

async function assertNameFree(db: AppDb, typeKey: string, name: string, exceptId?: string): Promise<void> {
  const clash = (
    await db
      .select({ id: p.id })
      .from(p)
      .where(and(eq(p.typeKey, typeKey), sql`lower(${p.name}) = lower(${name.trim()})`))
      .limit(1)
  )[0];
  if (clash && clash.id !== exceptId)
    throw duplicateError('name', `A ${typeTitle(typeKey)} printout named ${name.trim()} already exists`);
}

/** 404 for a template the person may not see, 403 for one that is also open to clients they don't have. */
async function assertEditable(db: AppDb, scope: Scope, id: string): Promise<void> {
  if (!(await getPrintout(db, scope, id)).editable)
    throw forbiddenError(
      'This template is also open to clients outside your current view. If you picked one client in the header, switch to All clients',
    );
}

async function writeClients(
  tx: AppDb,
  scope: Scope,
  id: string,
  allClients: boolean,
  clientIds: readonly string[],
): Promise<void> {
  if (allClients && scope.clientIds !== 'all')
    throw new AppError('VALIDATION', 'Pick the clients that can use this template', {
      fieldErrors: { allClients: ['Only a person who works with every client can open a template to all'] },
    });
  await tx.delete(s.printoutTemplateClients).where(eq(s.printoutTemplateClients.templateId, id));
  if (allClients) return;
  const unique = [...new Set(clientIds)];
  // A client outside the scope gets the same answer as one that does not exist.
  const valid = unique.length
    ? new Set(
        (await tx.select({ id: s.clients.id }).from(s.clients).where(inArray(s.clients.id, unique)))
          .map((r) => r.id)
          .filter((clientId) => hasClient(scope, clientId)),
      )
    : new Set<string>();
  if (valid.size !== unique.length)
    throw new AppError('VALIDATION', 'One of the selected clients no longer exists', {
      fieldErrors: { clientIds: ['Unknown client'] },
    });
  if (unique.length)
    await tx
      .insert(s.printoutTemplateClients)
      .values(unique.map((clientId) => ({ templateId: id, clientId, hasAccess: true })));
}

async function snapshot(db: AppDb, id: string): Promise<Record<string, unknown>> {
  const d = await getPrintout(db, EVERY_CLIENT, id);
  const names = d.clientIds.length
    ? (
        await db
          .select({ name: s.clients.name })
          .from(s.clients)
          .where(inArray(s.clients.id, [...d.clientIds]))
      )
        .map((c) => c.name)
        .sort()
        .join(', ')
    : '';
  return {
    name: d.name,
    description: d.description,
    recordsPerPage: d.recordsPerPage,
    printMode: d.printMode,
    printerType: d.printerType,
    status: d.status,
    template: templatesFor(d.typeKey).find((t) => t.key === d.baseTemplate)?.name ?? d.baseTemplate,
    paper: d.layout.paper,
    font: `${d.layout.font} ${d.layout.fontSize} pt`,
    logoPosition: d.layout.logoPosition,
    title: d.layout.title,
    footerText: d.layout.footerText,
    barcode: d.layout.barcodeType,
    printerLanguage: d.layout.family === 'label' ? d.layout.labelLanguage : undefined,
    sections: d.layout.sections
      .filter((x) => x.enabled)
      .map((x) => {
        const b = d.layout.blocks.find((blk) => `block:${blk.id}` === x.key);
        return b ? blockSummary(b) : x.key;
      })
      .join(' > '),
    columns: d.layout.columns
      .filter((x) => x.enabled)
      .map((x) => x.key)
      .join(', '),
    retailerPackingList: d.options.useRetailerPackingList,
    [CLIENT_ACCESS_FIELD]: d.allClients ? ALL_CLIENTS : names,
  };
}

const columnsOf = (input: PrintoutSave) => ({
  name: input.name.trim(),
  description: input.description.trim(),
  recordsPerPage: input.recordsPerPage,
  printMode: input.printMode,
  printerType: input.printerType,
  baseTemplate: input.baseTemplate,
  layout: { ...normalizeLayout(input.typeKey, input.layout) },
  options: input.options,
  allClients: input.allClients,
  isActive: input.isActive,
});

export async function createPrintout(
  tx: AppDb,
  auth: AuthContext,
  actor: Actor,
  input: PrintoutSave,
): Promise<{ id: string; name: string }> {
  await assertNameFree(tx, input.typeKey, input.name);
  const row = (
    await tx
      .insert(p)
      .values({
        typeKey: input.typeKey,
        ...columnsOf(input),
        isDefault: false,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .returning({ id: p.id, name: p.name })
  )[0];
  await writeClients(tx, auth.scope, row.id, input.allClients, input.clientIds);
  await logCreate(tx, domainCtxOf(actor, auth), {
    entityType: PRINTOUT_ENTITY,
    entityId: row.id,
    entityCode: row.name,
  });
  return row;
}

export async function updatePrintout(
  tx: AppDb,
  auth: AuthContext,
  actor: Actor,
  id: string,
  input: PrintoutSave,
): Promise<{ id: string; version: number }> {
  await assertEditable(tx, auth.scope, id);
  const before = await loadPrintout(tx, id);
  assertVersion(before.version, input.version);
  if (input.typeKey !== before.typeKey)
    throw new AppError('VALIDATION', "A printout can't change type", {
      fieldErrors: { typeKey: ['Type is fixed'] },
    });
  if (before.isDefault && !input.isActive)
    throw new AppError('VALIDATION', 'The default template must stay active', {
      fieldErrors: { isActive: ['The default template must stay active'] },
    });
  if (before.isDefault && !input.allClients)
    throw new AppError('VALIDATION', 'The default template is available to every client', {
      fieldErrors: { clientIds: ['The default template is available to every client'] },
    });
  await assertNameFree(tx, before.typeKey, input.name, id);
  const prev = await snapshot(tx, id);
  const after = (
    await tx
      .update(p)
      .set({
        ...columnsOf(input),
        updatedBy: actor.userId,
        updatedAt: new Date().toISOString(),
        version: sql`${p.version} + 1`,
      })
      .where(eq(p.id, id))
      .returning({ version: p.version, name: p.name })
  )[0];
  await writeClients(tx, auth.scope, id, input.allClients, input.clientIds);
  await logUpdate(
    tx,
    domainCtxOf(actor, auth),
    { entityType: PRINTOUT_ENTITY, entityId: id, entityCode: after.name },
    prev,
    await snapshot(tx, id),
  );
  return { id, version: after.version };
}

export async function duplicatePrintout(
  tx: AppDb,
  auth: AuthContext,
  actor: Actor,
  id: string,
): Promise<{ id: string; name: string }> {
  await assertEditable(tx, auth.scope, id);
  const src = await loadPrintout(tx, id);
  let name = `${src.name.replace(/ \(Default\)$/, '')} (copy)`;
  for (
    let i = 2;
    (
      await tx
        .select({ id: p.id })
        .from(p)
        .where(and(eq(p.typeKey, src.typeKey), sql`lower(${p.name}) = lower(${name})`))
        .limit(1)
    )[0];
    i += 1
  )
    name = `${src.name.replace(/ \(Default\)$/, '')} (copy ${i})`;
  const row = (
    await tx
      .insert(p)
      .values({
        typeKey: src.typeKey,
        name,
        description: src.description,
        recordsPerPage: src.recordsPerPage,
        printMode: src.printMode,
        printerType: src.printerType,
        baseTemplate: src.baseTemplate,
        layout: src.layout ?? normalizeLayout(src.typeKey, null),
        options: src.options,
        allClients: src.allClients,
        isActive: true,
        isDefault: false,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .returning({ id: p.id, name: p.name })
  )[0];
  const clients = await tx
    .select()
    .from(s.printoutTemplateClients)
    .where(eq(s.printoutTemplateClients.templateId, id));
  if (clients.length)
    await tx
      .insert(s.printoutTemplateClients)
      .values(clients.map((c) => ({ templateId: row.id, clientId: c.clientId, hasAccess: c.hasAccess })));
  await logCreate(tx, domainCtxOf(actor, auth), {
    entityType: PRINTOUT_ENTITY,
    entityId: row.id,
    entityCode: row.name,
  });
  return row;
}

export async function deletePrintouts(
  tx: AppDb,
  auth: AuthContext,
  actor: Actor,
  ids: readonly string[],
): Promise<BulkResult> {
  const ctx = domainCtxOf(actor, auth);
  return await runBulk(tx, ids, async (inner, id) => {
    await assertEditable(inner, auth.scope, id);
    const row = await loadPrintout(inner, id);
    if (row.isDefault)
      throw new AppError('INVALID_STATE', `${row.name} is the default template and can't be deleted`);
    await inner.delete(p).where(eq(p.id, id));
    await logDelete(inner, ctx, { entityType: PRINTOUT_ENTITY, entityId: id, entityCode: row.name });
  });
}

/**
 * The customers of the caller's scope each limited template is open to. A template that is missing
 * from the map is open to none of them, so it stays hidden from this person.
 */
async function templateClientsInScope(
  db: AppDb,
  scope: Scope,
  templateIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const c = s.printoutTemplateClients;
  const rows = templateIds.length
    ? await db
        .select({ templateId: c.templateId, clientId: c.clientId })
        .from(c)
        .where(and(inArray(c.templateId, [...templateIds]), eq(c.hasAccess, true), scopedWhere(c, scope)))
    : [];
  const open = new Map<string, string[]>();
  for (const row of rows) open.set(row.templateId, [...(open.get(row.templateId) ?? []), row.clientId]);
  return open;
}

/**
 * Templates for the print modal: active ones of the given types the client may use. A client the
 * caller is not assigned to answers 404, and a template limited to clients outside the caller's
 * scope is left out, so its name never shows (F-162). `clientIds` holds the caller's clients only.
 */
export async function printTemplatesFor(
  db: AppDb,
  scope: Scope,
  typeKeys: readonly string[],
  clientId: string | null,
) {
  if (clientId && !hasClient(scope, clientId)) throw notFoundError('Client');
  if (typeKeys.length === 0) return [];
  const rows = await db
    .select({
      id: p.id,
      typeKey: p.typeKey,
      name: p.name,
      description: p.description,
      printerType: p.printerType,
      isDefault: p.isDefault,
      allClients: p.allClients,
    })
    .from(p)
    .where(and(inArray(p.typeKey, [...typeKeys]), eq(p.isActive, true)))
    .orderBy(asc(p.typeKey), sql`${p.isDefault} DESC`, asc(p.name));
  const open = await templateClientsInScope(
    db,
    scope,
    rows.map((r) => r.id),
  );
  return rows
    .map((r) => ({
      ...r,
      isDefault: Boolean(r.isDefault),
      allClients: Boolean(r.allClients),
      clientIds: open.get(r.id) ?? [],
    }))
    .filter((r) => {
      if (r.allClients) return true;
      if (clientId) return r.clientIds.includes(clientId);
      return scope.clientIds === 'all' || r.clientIds.length > 0;
    });
}

/**
 * 404 unless the template is open to every client or to one the caller is assigned to (F-162).
 * For routes that take a template id. It holds for template designers too (F-172).
 */
export async function assertTemplateInScope(db: AppDb, scope: Scope, id: string): Promise<void> {
  const [row] = await db.select({ allClients: p.allClients }).from(p).where(eq(p.id, id)).limit(1);
  if (!row) throw notFoundError('Printout');
  if (row.allClients || scope.clientIds === 'all') return;
  if (!(await templateClientsInScope(db, scope, [id])).has(id)) throw notFoundError('Printout');
}

/**
 * True for a template row `id` this person may see by name: every template for a person with every
 * customer, else one open to a customer in their scope. False for a deleted template.
 */
export function templateNamedTo(auth: AuthContext, id: SQL): SQL {
  if (auth.scope.clientIds === 'all') return sql`true`;
  const c = s.printoutTemplateClients;
  const mine = auth.scope.clientIds.length ? inArray(c.clientId, [...auth.scope.clientIds]) : sql`false`;
  return sql`(EXISTS (SELECT 1 FROM ${p} WHERE ${p.id} = ${id} AND ${p.allClients} = true)
    OR EXISTS (SELECT 1 FROM ${c} WHERE ${c.templateId} = ${id} AND ${c.hasAccess} = true AND ${mine}))`;
}

/** A logged list of customer names, with every name that is not in `own` told as "other clients". */
function ownClientsOnly(value: string | null, own: readonly string[]): string | null {
  if (!value || value === ALL_CLIENTS) return value;
  // Whole names between separators: a name may hold a comma, so the text is not split.
  const seen = own.filter((name) => `, ${value}, `.includes(`, ${name}, `)).sort();
  return seen.join(', ') === value ? value : [...seen, 'other clients'].join(', ');
}

/**
 * Change log of one template. A person reads it only for a template open to one of their customers,
 * and a template they share with other customers does not name those (F-169, F-172).
 */
export async function printoutChangeLog(
  db: AppDb,
  auth: AuthContext,
  id: string,
  query: z.output<typeof changeLogPageSchema>,
) {
  const { scope } = auth;
  if (scope.clientIds === 'all') {
    await loadPrintout(db, id);
    return await changeLogResult(db, PRINTOUT_ENTITY, id, query);
  }
  await assertTemplateInScope(db, scope, id);
  const result = await changeLogResult(db, PRINTOUT_ENTITY, id, query);
  const own = scope.clientIds.length
    ? await db
        .select({ name: s.clients.name })
        .from(s.clients)
        .where(inArray(s.clients.id, [...scope.clientIds]))
    : [];
  const names = own.map((c) => c.name);
  return {
    ...result,
    data: result.data.map((row) => {
      if (row.field !== CLIENT_ACCESS_FIELD) return row;
      const fromValue = ownClientsOnly(row.fromValue, names);
      const toValue = ownClientsOnly(row.toValue, names);
      const message = modifiedMessage(
        row.fieldLabel ?? CLIENT_ACCESS_FIELD,
        messageSide(fromValue ?? ''),
        messageSide(toValue ?? ''),
      );
      return { ...row, fromValue, toValue, message };
    }),
  };
}

/** Bindable fields for the designer: built-in record fields plus active custom fields of the type's entity. */
export async function printoutCustomFields(db: AppDb, typeKey: string) {
  const entity =
    typeKey === 'product-label' ? 'product' : typeKey === 'location-label' ? 'location' : 'shipment_order';
  return await customBindableFields(db, entity);
}

/** Records + branding for the designer's in-browser canvas preview (same data the PDF uses). */
export async function previewRecords(
  db: AppDb,
  auth: AuthContext,
  typeKey: string,
  sampleIds: readonly string[],
) {
  if (!getPrintType(typeKey)) throw notFoundError('Printout type');
  const company = await getCompany(db);
  const b = await getBranding(db);
  return {
    records: await recordsForPreview(db, auth, typeKey, sampleIds),
    companyName: company.displayName,
    logoUrl: b && !b.logoOnPrintouts ? null : company.logoUrl,
    brandAccent: b?.printoutAccent ? b.accentColor : null,
  };
}

/** ZPL II preview for label templates (raw text the printer receives). */
export async function previewZpl(
  db: AppDb,
  auth: AuthContext,
  typeKey: string,
  layout: PrintoutLayout,
  sampleIds: readonly string[],
  copies = 1,
): Promise<string> {
  if (!getPrintType(typeKey)) throw notFoundError('Printout type');
  const company = await getCompany(db);
  return renderLayoutZpl(
    normalizeLayout(typeKey, layout),
    await recordsForPreview(db, auth, typeKey, sampleIds),
    { companyName: company.displayName },
    copies,
  );
}

/** Live preview PDF for the designer (or a saved template). */
export async function previewPdf(
  db: AppDb,
  auth: AuthContext,
  typeKey: string,
  layout: PrintoutLayout,
  sampleIds: readonly string[],
): Promise<Uint8Array> {
  if (!getPrintType(typeKey)) throw notFoundError('Printout type');
  const company = await getCompany(db);
  const brand = await branded(db, normalizeLayout(typeKey, layout));
  const logo = brand.showLogo ? await readCompanyLogo(db, fileStore()) : null;
  return renderLayoutPdf(typeKey, brand.layout, await recordsForPreview(db, auth, typeKey, sampleIds), {
    companyName: company.displayName,
    logo: logo ? { bytes: new Uint8Array(logo.bytes), mime: logo.mime } : null,
  });
}

/**
 * Prints records with a saved template's layout (the template picked in the print dialog).
 * Barcode labels only: returns null for types whose records don't map onto the designer
 * (documents print from orders), so the caller falls back to the built-in printout.
 */
export async function renderTemplatePrint(
  db: AppDb,
  templateId: string,
  request: PrintRequest,
): Promise<PrintOutput | null> {
  const { typeKey, records, options } = printRequestSchema.parse(request);
  const t = await loadPrintout(db, templateId);
  if (t.typeKey !== typeKey)
    throw new AppError('VALIDATION', `"${t.name}" is a ${typeTitle(t.typeKey)} template`, {
      fieldErrors: { templateId: [`Pick a ${typeTitle(typeKey)} template`] },
    });
  if (!t.isActive) throw new AppError('INVALID_STATE', `"${t.name}" is inactive`);
  const docs = labelDocRecords(typeKey, records);
  if (!docs) return null;
  const company = await getCompany(db);
  if (options.format === 'zpl')
    return zplOutput(
      renderLayoutZpl(
        normalizeLayout(typeKey, t.layout),
        docs,
        { companyName: company.displayName },
        options.copies,
      ),
    );
  const brand = await branded(db, normalizeLayout(typeKey, t.layout));
  const logo = brand.showLogo ? await readCompanyLogo(db, fileStore()) : null;
  const copies = docs.flatMap((d) => Array.from({ length: options.copies }, () => d));
  return pdfOutput(
    await renderLayoutPdf(typeKey, brand.layout, copies, {
      companyName: company.displayName,
      logo: logo ? { bytes: new Uint8Array(logo.bytes), mime: logo.mime } : null,
    }),
  );
}
