/**
 * The only actions a platform API token can run in Pulse (docs/integration/AGENT_WRITE_API.md sections
 * 3 and 11). Each write is an operation a screen already has; nothing else is reachable. The list is
 * frozen in `actions.test.ts`.
 *
 * Left out on purpose: every delete, month close and reopen, day review, settings and cost rules, who
 * may see what (roles, money), device links and PINs, time clock punches, alerts, goals, reports and
 * their schedules, sample and purge data, and links to CRM, WMS, Projects and programs (a Pulse token
 * must not write to, or bind, another app).
 */
import 'server-only';
import { requirePermission, type Permission } from '@/server/request-permission';
import { agentAction, type AgentAction, type AgentWriteOptions } from '@kitstak/db/agent-endpoint';
import { z } from 'zod';
import {
  getJob,
  getLogGrid,
  getSettings,
  listClients,
  listCosts,
  listIndirect,
  listItems,
  listJobs,
  listJobTypes,
  listLaborClasses,
  listLaborRates,
  listMaterialUsage,
  listOrgPeople,
  listPaidHours,
  listProductionPage,
  listRevenue,
  listSites,
  listVasEntries,
  listVasServices,
} from '@/server/domain';
import type { DomainContext } from '@/server/domain/_shared';
import { isoDate, jobStatus, uuid } from '@/server/actions/schemas';
import { DomainError } from '@/server/errors';
import { operation, type Operation } from '@/server/operations/_operation';
import {
  createClientOperation,
  createItemOperation,
  createJobTypeOperation,
  createVasServiceOperation,
  updateClientOperation,
  updateItemOperation,
  updateJobTypeOperation,
  updateVasServiceOperation,
} from '@/server/operations/catalog';
import { saveMaterialUsageOperation } from '@/server/operations/entries';
import {
  addNoteOperation,
  archiveJobOperation,
  createJobOperation,
  setJobStatusOperation,
  updateJobOperation,
} from '@/server/operations/jobs';
import {
  createLaborClassOperation,
  createLaborRateOperation,
  previewLaborRateOperation,
  updateLaborClassOperation,
  updateLaborRateOperation,
} from '@/server/operations/labor';
import {
  saveIndirectEntryOperation,
  saveProductionBulkOperation,
  saveProductionEntryOperation,
} from '@/server/operations/log';
import { createSiteOperation, updateSiteOperation } from '@/server/operations/settings';
import {
  guardedSaveCost,
  guardedSavePaidHours,
  guardedSavePlan,
  guardedSaveRevenue,
  guardedSaveServiceEntry,
  guardedSetJobPrice,
} from './guarded';
import {
  importAddRows,
  importCheck,
  importCommit,
  importCreate,
  importDiscard,
  importGet,
  importRows,
  importStreams,
  importTemplate,
  importUndo,
  IMPORT_TIMEOUT_SECONDS,
} from './imports';

/** Entries one `*.save_many` call may write: all of them or none. */
export const MAX_ENTRIES = 100;
/** Lines one `production.save_many` call may write. More go through an import. */
export const MAX_PRODUCTION_LINES = 500;
/** Raw import rows are staged, not saved, so they count for less against the limit. */
const ROWS_PER_RECORD = 10;
const PAGE = 500;

type Action = AgentAction<DomainContext>;
const write = <S extends z.ZodType, T>(
  permission: Permission,
  op: Operation<S, T>,
  options: AgentWriteOptions<z.output<S>> = {},
): Action =>
  agentAction<DomainContext, z.output<S>>('write', (ctx) => requirePermission(ctx, permission), op, options);
const read = <S extends z.ZodType, T>(
  permission: Permission,
  schema: S,
  run: Operation<S, T>['run'],
): Action =>
  agentAction<DomainContext, z.output<S>>(
    'read',
    (ctx) => requirePermission(ctx, permission),
    operation(schema, run),
  );
const readOp = <S extends z.ZodType, T>(permission: Permission, op: Operation<S, T>): Action =>
  agentAction<DomainContext, z.output<S>>('read', (ctx) => requirePermission(ctx, permission), op);

const NO_LINKS = 'An API token cannot link Pulse to records in other apps. Do that in Pulse.';
const NO_OWNER = 'An API token cannot change who owns something. Do that in Pulse.';
const NO_DEFAULT = 'An API token cannot change which one is the default. Do that in Pulse.';

/** Many of one entry: one after another, in one transaction. */
const manyOf = <S extends z.ZodType, T>(permission: Permission, op: Operation<S, T>): Action =>
  write(
    permission,
    operation(z.object({ entries: z.array(op.schema).min(1).max(MAX_ENTRIES) }), async (data, ctx) => {
      const saved: T[] = [];
      for (const [index, entry] of data.entries.entries()) {
        try {
          saved.push(await op.run(entry as z.output<S>, ctx));
        } catch (error: unknown) {
          throw error instanceof DomainError
            ? new DomainError(
                error.code,
                `Entry ${index + 1}: ${error.message}`,
                error.fields && { ...error.fields },
              )
            : error;
        }
      }
      return saved;
    }),
    { records: (data) => data.entries.length },
  );

const range = { from: isoDate.optional(), to: isoDate.optional() };
const limit = z.number().int().min(1).max(PAGE).optional();
/** Only what each reader filters by: a filter it leaves out would answer with every row. */
const entryFilters = z.object({
  jobId: uuid.optional(),
  clientId: uuid.optional(),
  siteId: uuid.optional(),
  ...range,
  limit,
});
const dayFilters = z.object({ siteId: uuid.optional(), ...range, limit });
const none = z.object({});

const linksAnother = (data: { coreCustomerId?: string | null; crmAccountItemId?: string | null }) =>
  data.coreCustomerId !== undefined || data.crmAccountItemId !== undefined;

export const AGENT_ACTIONS: Readonly<Record<string, Action>> = {
  // Reads: what a writer needs to look up first. As the token's owner, never more.
  'settings.get': read('pulse:read', none, (_data, ctx) => getSettings(ctx)),
  'people.list': read('pulse:read', none, (_data, ctx) => listOrgPeople(ctx)),
  'sites.list': read('pulse:read', none, (_data, ctx) => listSites(ctx)),
  'clients.list': read(
    'pulse:read',
    z.object({ q: z.string().max(120).optional(), includeInactive: z.boolean().optional() }),
    (data, ctx) => listClients(ctx, data),
  ),
  'job_types.list': read('pulse:read', z.object({ includeArchived: z.boolean().optional() }), (data, ctx) =>
    listJobTypes(ctx, data),
  ),
  'labor_classes.list': read(
    'pulse:read',
    z.object({ includeArchived: z.boolean().optional() }),
    (data, ctx) => listLaborClasses(ctx, data),
  ),
  'labor_rates.list': read('money:read', z.object({ laborClassId: uuid.optional() }), (data, ctx) =>
    listLaborRates(ctx, data),
  ),
  'labor_rates.preview': readOp('rate:manage', previewLaborRateOperation),
  'items.list': read(
    'pulse:read',
    z.object({ q: z.string().max(120).optional(), clientId: uuid.optional(), limit }),
    (data, ctx) => listItems(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'services.list': read('pulse:read', z.object({ includeInactive: z.boolean().optional() }), (data, ctx) =>
    listVasServices(ctx, data),
  ),
  'jobs.list': read(
    'pulse:read',
    z.object({
      tab: z.enum(['open', 'all', 'completed', 'planned']).optional(),
      q: z.string().max(120).optional(),
      clientId: uuid.optional(),
      status: z.array(jobStatus).max(5).optional(),
      includeArchived: z.boolean().optional(),
    }),
    async (data, ctx) =>
      (await listJobs(ctx, data)).filter((job) => data.includeArchived || job.archivedAt === null),
  ),
  // An id or a job number: the same lookup the job page uses.
  'jobs.get': read('pulse:read', z.object({ job: z.string().trim().min(1).max(60) }), (data, ctx) =>
    getJob(ctx, data.job),
  ),
  'production.list': read(
    'pulse:read',
    z.object({ ...entryFilters.shape, offset: z.number().int().min(0).max(1_000_000).optional() }),
    (data, ctx) => listProductionPage(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'production.day': read('pulse:read', z.object({ date: isoDate, siteId: uuid.optional() }), (data, ctx) =>
    getLogGrid(ctx, data),
  ),
  'indirect.list': read('pulse:read', dayFilters, (data, ctx) =>
    listIndirect(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'paid_hours.list': read('pulse:read', dayFilters, (data, ctx) =>
    listPaidHours(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'materials.list': read('pulse:read', entryFilters.omit({ clientId: true }), (data, ctx) =>
    listMaterialUsage(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'costs.list': read('pulse:read', entryFilters, (data, ctx) =>
    listCosts(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'revenue.list': read('pulse:read', entryFilters.omit({ siteId: true }), (data, ctx) =>
    listRevenue(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'service_entries.list': read('pulse:read', entryFilters, (data, ctx) =>
    listVasEntries(ctx, { ...data, limit: data.limit ?? PAGE }),
  ),
  'imports.streams': readOp('pulse:read', importStreams),
  'imports.template': readOp('pulse:read', importTemplate),
  'imports.get': readOp('pulse:read', importGet),
  'imports.rows': readOp('pulse:read', importRows),

  // Setup
  'sites.create': write('settings:manage', createSiteOperation, {
    refuse: (data) => (data.isDefault ? NO_DEFAULT : null),
  }),
  'sites.update': write('settings:manage', updateSiteOperation, {
    refuse: ({ patch }) => {
      if (patch.isDefault !== undefined) return NO_DEFAULT;
      return patch.timezone !== undefined
        ? 'An API token cannot change the time zone of a site. Do that in Pulse.'
        : null;
    },
  }),
  'clients.create': write('job:manage', createClientOperation, {
    refuse: (data) => (linksAnother(data) ? NO_LINKS : null),
  }),
  'clients.update': write('job:manage', updateClientOperation, {
    refuse: ({ patch }) => (linksAnother(patch) ? NO_LINKS : null),
  }),
  'job_types.create': write('job:manage', createJobTypeOperation),
  'job_types.update': write('job:manage', updateJobTypeOperation),
  'labor_classes.create': write('rate:manage', createLaborClassOperation, {
    refuse: (data) => (data.isDefault ? NO_DEFAULT : null),
  }),
  'labor_classes.update': write('rate:manage', updateLaborClassOperation, {
    refuse: ({ patch }) => (patch.isDefault !== undefined ? NO_DEFAULT : null),
  }),
  'labor_rates.create': write('rate:manage', createLaborRateOperation),
  'labor_rates.update': write('rate:manage', updateLaborRateOperation),
  'items.create': write('cost:manage', createItemOperation),
  'items.update': write('cost:manage', updateItemOperation),
  'services.create': write('vas:manage', createVasServiceOperation),
  'services.update': write('vas:manage', updateVasServiceOperation),

  // Jobs
  'jobs.create': write('job:manage', createJobOperation, {
    refuse: (data) => {
      if (data.links !== undefined || data.linkProgramId !== undefined) return NO_LINKS;
      return data.ownerId !== undefined ? NO_OWNER : null;
    },
  }),
  'jobs.update': write('job:manage', updateJobOperation, {
    refuse: ({ patch }) => (patch.ownerId !== undefined ? NO_OWNER : null),
  }),
  'jobs.set_status': write('job:manage', setJobStatusOperation),
  'jobs.set_price': write('revenue:manage', guardedSetJobPrice),
  'jobs.save_plan': write('plan:manage', guardedSavePlan),
  'jobs.archive': write('job:manage', archiveJobOperation),
  'notes.add': write('production:log', addNoteOperation),

  // Work and money
  'production.save': write('production:log', saveProductionEntryOperation, {
    refuse: (data) => (data.pmTaskId !== undefined ? NO_LINKS : null),
  }),
  'production.save_many': write('production:log', saveProductionBulkOperation, {
    records: (data) => data.entries.length,
    refuse: (data) => {
      if (data.entries.some((entry) => entry.pmTaskId !== undefined)) return NO_LINKS;
      return data.entries.length > MAX_PRODUCTION_LINES
        ? `Send at most ${MAX_PRODUCTION_LINES} lines at a time, or use an import.`
        : null;
    },
  }),
  'indirect.save': write('production:log', saveIndirectEntryOperation),
  'indirect.save_many': manyOf('production:log', saveIndirectEntryOperation),
  'paid_hours.save': write('production:log', guardedSavePaidHours),
  'paid_hours.save_many': manyOf('production:log', guardedSavePaidHours),
  'materials.save': write('material:log', saveMaterialUsageOperation),
  'materials.save_many': manyOf('material:log', saveMaterialUsageOperation),
  'costs.save': write('cost:manage', guardedSaveCost),
  'costs.save_many': manyOf('cost:manage', guardedSaveCost),
  'revenue.save': write('revenue:manage', guardedSaveRevenue),
  'revenue.save_many': manyOf('revenue:manage', guardedSaveRevenue),
  'service_entries.save': write('vas:manage', guardedSaveServiceEntry),
  'service_entries.save_many': manyOf('vas:manage', guardedSaveServiceEntry),

  // CSV imports
  'imports.create': write('pulse:read', importCreate),
  'imports.add_rows': write('pulse:read', importAddRows, {
    records: (data) => Math.ceil(data.rows.length / ROWS_PER_RECORD),
  }),
  'imports.check': write('pulse:read', importCheck, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.commit': write('pulse:read', importCommit, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.undo': write('pulse:read', importUndo, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.discard': write('pulse:read', importDiscard),
};
