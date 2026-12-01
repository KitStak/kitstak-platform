/**
 * The only actions a platform API token can run in Projects (docs/integration/AGENT_WRITE_API.md
 * section 3). Each write is an operation a screen already has; nothing else is reachable. The list is
 * frozen in `actions.test.ts`.
 *
 * Left out on purpose: every delete (taking a link off deletes it), sharing (visibility, members,
 * owners, who may see money), price overrides on one build, month close and reopen, Pulse jobs (a Projects token must not write to another app), templates, automations,
 * forms, goals, cycles, views and imports.
 */
import 'server-only';
import { z } from 'zod';
import { getProjectDetail, getTaskDetail, listOrgPeople, listProjects, listSpaces, resolveTaskKey } from '@/server/domain';
import type { DomainContext } from '@/server/domain/_shared';
import {
  getOutputSheet,
  getProgramDetail,
  listAttributes,
  listBuilds,
  listCardVersions,
  listOneTimeCharges,
  listPrograms,
  listSchedules,
  listVariants,
} from '@/server/domain/programs';
import { createBuildOperation, createBuildsOperation, cancelBuildsOperation, restoreBuildsOperation, updateBuildOperation } from '@/server/operations/builds';
import { addCommentOperation } from '@/server/operations/comments';
import { addLinkOperation } from '@/server/operations/links';
import { operation, type Operation } from '@/server/operations/_operation';
import { logOutputOperation } from '@/server/operations/output';
import {
  addOneTimeChargeOperation,
  createDraftVersionOperation,
  publishVersionOperation,
  updateDraftVersionOperation,
  updateOneTimeChargeOperation,
} from '@/server/operations/price-cards';
import { createProgramOperation, updateProgramSettingsOperation } from '@/server/operations/programs';
import { archiveProjectOperation, createProjectOperation } from '@/server/operations/projects';
import { createScheduleOperation, endScheduleOperation, pauseScheduleOperation, resumeScheduleOperation, updateScheduleOperation } from '@/server/operations/schedules';
import { createSpaceOperation } from '@/server/operations/spaces';
import {
  createCustomFieldOperation,
  createLabelOperation,
  createMilestoneOperation,
  createSectionOperation,
  createStatusOperation,
  updateMilestoneOperation,
  updateStatusOperation,
} from '@/server/operations/structure';
import { addDependencyOperation, createSchema as createTaskSchema, createTaskOperation, moveTaskOperation, setTaskDoneOperation, setTaskLabelsOperation } from '@/server/operations/tasks';
import { addManualTimeOperation } from '@/server/operations/time';
import { createVariantsOperation, restoreVariantOperation, retireVariantOperation, saveAttributesOperation, setVariantRateOperation, updateVariantOperation } from '@/server/operations/variants';
import { guardedLinkRecord, guardedUpdateProgram, guardedUpdateProject, guardedUpdateTask } from './guarded';
import { parseTaskKey } from '@/lib/task-key';
import { notFound } from '@/server/errors';

/** Tasks one `tasks.create_many` call may make: all of them or none. */
export const MAX_TASKS = 100;

export interface AgentAction {
  readonly level: 'read' | 'write';
  readonly schema: z.ZodType;
  readonly run: (data: unknown, ctx: DomainContext) => Promise<unknown>;
  /** Records one call writes, for the per token limit. */
  readonly records: (data: unknown) => number;
  /** Why this input is not allowed with a token, or null. */
  readonly refuse: (data: unknown) => string | null;
}

interface WriteOptions<D> {
  readonly records?: (data: D) => number;
  readonly refuse?: (data: D) => string | null;
}

function entry<S extends z.ZodType, T>(level: AgentAction['level'], op: Operation<S, T>, options: WriteOptions<z.output<S>>): AgentAction {
  // The endpoint parses with `schema` before it calls the others, so the cast is what it checked.
  return {
    level,
    schema: op.schema,
    run: (data, ctx) => op.run(data as z.output<S>, ctx),
    records: (data) => Math.max(1, options.records?.(data as z.output<S>) ?? 1),
    refuse: (data) => options.refuse?.(data as z.output<S>) ?? null,
  };
}

const write = <S extends z.ZodType, T>(op: Operation<S, T>, options: WriteOptions<z.output<S>> = {}): AgentAction => entry('write', op, options);
const read = <S extends z.ZodType, T>(schema: S, run: Operation<S, T>['run']): AgentAction => entry('read', operation(schema, run), {});

const NO_SHARING = 'An API token cannot change who can see something. Do that in Projects.';
const NO_PULSE = 'A Projects token cannot change Pulse. Link the Pulse job in Projects.';
const NO_OWNER = 'An API token cannot change who owns something. Do that in Projects.';
const NO_OVERRIDE = 'An API token cannot override the price of one build. Use the price card, or do it in Projects.';
/** Builds a schedule line may plan at once, for the limit: it plans ahead when it is made or changed. */
const BUILDS_PER_LINE = 10;

const createTasksOperation = operation(
  z.object({ projectId: z.uuid(), tasks: z.array(createTaskSchema.omit({ projectId: true })).min(1).max(MAX_TASKS) }),
  async (data, ctx) => {
    const made = [];
    // One after another: task numbers and positions follow the order given.
    for (const task of data.tasks) made.push(await createTaskOperation.run({ ...task, projectId: data.projectId }, ctx));
    return made;
  },
);

const projectKey = z.string().trim().min(2).max(6);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.');

async function taskByRef(ctx: DomainContext, ref: string) {
  const parsed = parseTaskKey(ref);
  if (!parsed) throw notFound('That task');
  return getTaskDetail(ctx, await resolveTaskKey(ctx, parsed.projectKey, parsed.number));
}

async function programOverview(ctx: DomainContext, key: string) {
  const program = await getProgramDetail(ctx, key);
  const [attributes, variants, priceCard, oneTime, schedules] = [
    await listAttributes(ctx, key),
    await listVariants(ctx, key, { includeRetired: true }),
    await listCardVersions(ctx, key),
    await listOneTimeCharges(ctx, key),
    await listSchedules(ctx, key),
  ];
  return { program, attributes, variants, priceCard, oneTime, schedules };
}

export const AGENT_ACTIONS: Readonly<Record<string, AgentAction>> = {
  // Reads: what a writer needs to look up first. As the token's owner, never more.
  'spaces.list': read(z.object({}), (_data, ctx) => listSpaces(ctx)),
  'people.list': read(z.object({}), (_data, ctx) => listOrgPeople(ctx)),
  'projects.list': read(z.object({ search: z.string().max(120).optional(), includeArchived: z.boolean().optional() }), (data, ctx) => listProjects(ctx, data)),
  'projects.get': read(z.object({ key: projectKey }), (data, ctx) => getProjectDetail(ctx, { key: data.key.toUpperCase() })),
  'tasks.get': read(z.object({ key: z.string().trim().min(3).max(40) }), (data, ctx) => taskByRef(ctx, data.key)),
  'programs.list': read(z.object({ includeArchived: z.boolean().optional() }), (data, ctx) => listPrograms(ctx, data)),
  'programs.get': read(z.object({ key: projectKey }), (data, ctx) => programOverview(ctx, data.key.toUpperCase())),
  'programs.builds': read(z.object({ key: projectKey, from: day.optional(), to: day.optional() }), (data, ctx) =>
    listBuilds(ctx, data.key.toUpperCase(), { from: data.from, to: data.to }),
  ),
  'programs.output_sheet': read(z.object({ key: projectKey, date: day }), (data, ctx) => getOutputSheet(ctx, data.key.toUpperCase(), data.date)),

  // Projects and tasks
  'spaces.create': write(createSpaceOperation, { refuse: (data) => (data.isPrivate ? NO_SHARING : null) }),
  'projects.create': write(createProjectOperation, {
    refuse: (data) => {
      if (data.members || data.visibility) return NO_SHARING;
      return data.wmsRef || data.crmItemId ? 'An API token links records with links.add.' : null;
    },
  }),
  'projects.update': write(guardedUpdateProject, {
    refuse: (data) => {
      const { visibility, ownerId, settings, key, spaceId, crmCustomerId, crmItemId, wmsRef } = data.patch;
      if (visibility) return NO_SHARING;
      if (ownerId !== undefined) return NO_OWNER;
      const fixed = [settings, key, spaceId, crmCustomerId, crmItemId, wmsRef].some((value) => value !== undefined);
      return fixed ? 'An API token cannot change a project key, space, settings or linked records. Do that in Projects.' : null;
    },
  }),
  'projects.archive': write(archiveProjectOperation),
  'tasks.create': write(createTaskOperation),
  'tasks.create_many': write(createTasksOperation, { records: (data) => data.tasks.length }),
  'tasks.update': write(guardedUpdateTask),
  'tasks.move': write(moveTaskOperation),
  'tasks.set_done': write(setTaskDoneOperation),
  'tasks.set_labels': write(setTaskLabelsOperation),
  'tasks.add_dependency': write(addDependencyOperation),
  'tasks.comment': write(addCommentOperation, { refuse: (data) => (data.attachmentIds?.length ? 'An API token cannot attach files.' : null) }),
  'tasks.add_time': write(addManualTimeOperation),
  'statuses.create': write(createStatusOperation),
  'statuses.update': write(updateStatusOperation),
  'sections.create': write(createSectionOperation),
  'labels.create': write(createLabelOperation),
  'fields.create': write(createCustomFieldOperation),
  'milestones.create': write(createMilestoneOperation),
  'milestones.update': write(updateMilestoneOperation),
  'links.add': write(addLinkOperation),

  // Programs
  'programs.create': write(createProgramOperation, {
    records: (data) => data.variants.rows.length + data.variants.manual.length + (data.schedule.enabled ? data.schedule.lines.length * BUILDS_PER_LINE : 0),
    refuse: (data) => {
      if (data.links.pulseJobId || data.links.createPulseJob) return NO_PULSE;
      return data.links.members?.length ? NO_SHARING : null;
    },
  }),
  'programs.update': write(guardedUpdateProgram, {
    refuse: (data) => {
      if (data.patch.visibility) return NO_SHARING;
      return data.patch.ownerId !== undefined ? NO_OWNER : null;
    },
  }),
  'programs.update_settings': write(updateProgramSettingsOperation, { refuse: (data) => (data.patch.moneyMinRole ? NO_SHARING : null) }),
  'variants.save_attributes': write(saveAttributesOperation),
  'variants.create': write(createVariantsOperation, { records: (data) => data.rows.length }),
  'variants.update': write(updateVariantOperation),
  'variants.retire': write(retireVariantOperation),
  'variants.restore': write(restoreVariantOperation),
  'variants.set_rate': write(setVariantRateOperation),
  'price_card.create_draft': write(createDraftVersionOperation),
  'price_card.update_draft': write(updateDraftVersionOperation),
  'price_card.publish': write(publishVersionOperation),
  'charges.add': write(addOneTimeChargeOperation),
  'charges.update': write(updateOneTimeChargeOperation),
  'schedules.create': write(createScheduleOperation, { records: (data) => data.input.lines.length * BUILDS_PER_LINE }),
  'schedules.update': write(updateScheduleOperation, { records: (data) => (data.patch.lines?.length ?? 1) * BUILDS_PER_LINE }),
  'schedules.pause': write(pauseScheduleOperation),
  'schedules.resume': write(resumeScheduleOperation, { records: () => BUILDS_PER_LINE }),
  'schedules.end': write(endScheduleOperation),
  'builds.create': write(createBuildOperation, { refuse: (data) => (data.rateOverride === undefined || data.rateOverride === null ? null : NO_OVERRIDE) }),
  'builds.create_many': write(createBuildsOperation, { records: (data) => data.rows.length }),
  'builds.update': write(updateBuildOperation, {
    refuse: (data) => {
      if (data.patch.rateOverride !== undefined) return NO_OVERRIDE;
      return data.patch.assigneeId !== undefined ? 'An API token cannot reassign a build. Do that in Projects.' : null;
    },
  }),
  'builds.cancel': write(cancelBuildsOperation, { records: (data) => data.ids.length }),
  'builds.restore': write(restoreBuildsOperation, { records: (data) => data.ids.length }),
  'output.log': write(logOutputOperation, { records: (data) => data.entries.length }),
  'records.link': write(guardedLinkRecord, {
    refuse: (data) => {
      if (data.from.type === 'pulse_job' || data.to.type === 'pulse_job') return NO_PULSE;
      return data.cache ? 'An API token cannot set the title or address of a link.' : null;
    },
  }),
};

/** Own keys only, so `constructor` and friends are not actions. */
export function findAction(name: string): AgentAction | null {
  return Object.hasOwn(AGENT_ACTIONS, name) ? (AGENT_ACTIONS[name] ?? null) : null;
}
