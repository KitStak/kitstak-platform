/**
 * The only actions a platform API token can run in Crew (docs/integration/AGENT_WRITE_API.md sections 3
 * and 12). Each write is an operation a screen already has; nothing else is reachable. The list is
 * frozen in `actions.test.ts`.
 *
 * Left out on purpose: pay, contact and private details (reads), PINs and badges, logins, roles,
 * settings, agency links and what comes in through them, sending a schedule, shift requests, notices,
 * sample data, and everything that archives, removes or clears. An archived row frees its code and has
 * no way back on a screen, so for a token it is a delete.
 */
import 'server-only';
import { agentAction, type AgentAction, type AgentWriteOptions } from '@kitstak/db/agent-endpoint';
import { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import { getScheduleWeek } from '@/server/domain/schedule';
import { operation, type Operation } from '@/server/operations/_operation';
import {
  addFromTemplatesOperation,
  assignCrewOperation,
  assignPersonOperation,
  copyLastWeekOperation,
  createShiftOperation,
  createTemplateOperation,
  scheduleDate,
  updateShiftOperation,
} from '@/server/operations/schedule';
import {
  createAreaOperation,
  createLaborClassOperation,
  createSiteOperation,
} from '@/server/operations/setup';
import {
  agenciesList,
  guardedCreateAgency,
  guardedUpdateAgency,
  guardedUpdateArea,
  guardedUpdateLaborClass,
  guardedUpdateSite,
  guardedUpdateTemplate,
  laborClassesList,
  sitesList,
  templatesList,
} from './guarded';
import {
  IMPORT_TIMEOUT_SECONDS,
  importAddRows,
  importCheck,
  importCommit,
  importCreate,
  importDiscard,
  importGet,
  importRows,
  importTemplate,
  importUndo,
} from './imports';
import {
  createManyPeople,
  createOnePerson,
  peopleGet,
  peopleList,
  refuseNewPerson,
  updateManyPeople,
  updateOnePerson,
} from './people';

/** Raw import rows are staged, not saved, so they count for less against the limit. */
const ROWS_PER_RECORD = 10;

type Action = AgentAction<DomainContext>;
const write = <S extends z.ZodType, T>(
  op: Operation<S, T>,
  options: AgentWriteOptions<z.output<S>> = {},
): Action => agentAction<DomainContext, z.output<S>>('write', op, options);
const read = <S extends z.ZodType, T>(op: Operation<S, T>): Action =>
  agentAction<DomainContext, z.output<S>>('read', op);

const NO_DEFAULT = 'An API token cannot change which one is the default. Do that in Crew.';
const NO_REASON =
  'An API token cannot put someone on a shift against a warning that needs a reason. Do that in Crew.';
const refuseReason = (data: { overrideReason?: string | null }) =>
  data.overrideReason === undefined ? null : NO_REASON;
const NO_NOTE = 'An API token cannot change the note of a shift. Do that in Crew.';
const refuseDefault = (data: { isDefault?: boolean }) => (data.isDefault === undefined ? null : NO_DEFAULT);

/** The working week as the token's owner sees it, sent or not. */
const scheduleWeek = operation(
  z.object({ siteId: z.string().uuid().optional(), week: scheduleDate.optional() }),
  (data, ctx) => getScheduleWeek(ctx, data),
);

export const AGENT_ACTIONS: Readonly<Record<string, Action>> = {
  // Reads: what a writer needs to look up first. As the token's owner, never more.
  'sites.list': read(sitesList),
  'labor_classes.list': read(laborClassesList),
  'agencies.list': read(agenciesList),
  'people.list': read(peopleList),
  'people.get': read(peopleGet),
  'templates.list': read(templatesList),
  'schedule.week': read(scheduleWeek),
  'imports.template': read(importTemplate),
  'imports.get': read(importGet),
  'imports.rows': read(importRows),

  // Setup
  'sites.create': write(createSiteOperation, { refuse: refuseDefault }),
  'sites.update': write(guardedUpdateSite),
  'areas.create': write(createAreaOperation),
  'areas.update': write(guardedUpdateArea),
  'labor_classes.create': write(createLaborClassOperation, { refuse: refuseDefault }),
  'labor_classes.update': write(guardedUpdateLaborClass),
  'agencies.create': write(guardedCreateAgency),
  'agencies.update': write(guardedUpdateAgency),

  // People
  'people.create': write(createOnePerson, { refuse: refuseNewPerson }),
  'people.create_many': write(createManyPeople, {
    records: (data) => data.people.length,
    refuse: (data) => data.people.map(refuseNewPerson).find((refusal) => refusal !== null) ?? null,
  }),
  'people.update': write(updateOnePerson),
  'people.update_many': write(updateManyPeople, { records: (data) => data.people.length }),

  // The working schedule. Nobody is told until a person sends the week in Crew.
  'templates.create': write(createTemplateOperation, { refuse: refuseDefault }),
  'templates.update': write(guardedUpdateTemplate),
  'shifts.add_from_templates': write(addFromTemplatesOperation),
  'shifts.create': write(createShiftOperation),
  'shifts.update': write(updateShiftOperation, {
    refuse: (data) => (data.note === undefined ? null : NO_NOTE),
  }),
  'shifts.assign': write(assignPersonOperation, { refuse: refuseReason }),
  'shifts.assign_crew': write(assignCrewOperation, {
    records: (data) => data.personIds.length,
    refuse: refuseReason,
  }),
  'schedule.copy_last_week': write(copyLastWeekOperation),

  // The People import
  'imports.create': write(importCreate),
  'imports.add_rows': write(importAddRows, {
    records: (data) => Math.ceil(data.rows.length / ROWS_PER_RECORD),
  }),
  'imports.check': write(importCheck, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.commit': write(importCommit, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.undo': write(importUndo, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.discard': write(importDiscard),
};
