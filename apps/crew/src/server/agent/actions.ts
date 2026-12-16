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
import { requirePermission, type Permission } from '@/server/request-permission';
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
  permission: Permission,
  op: Operation<S, T>,
  options: AgentWriteOptions<z.output<S>> = {},
): Action =>
  agentAction<DomainContext, z.output<S>>('write', (ctx) => requirePermission(ctx, permission), op, options);
const read = <S extends z.ZodType, T>(permission: Permission, op: Operation<S, T>): Action =>
  agentAction<DomainContext, z.output<S>>('read', (ctx) => requirePermission(ctx, permission), op);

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
  'sites.list': read('crew:read', sitesList),
  'labor_classes.list': read('crew:read', laborClassesList),
  'agencies.list': read('crew:read', agenciesList),
  'people.list': read('crew:read', peopleList),
  'people.get': read('crew:read', peopleGet),
  'templates.list': read('schedule:read', templatesList),
  'schedule.week': read('schedule:read', scheduleWeek),
  'imports.template': read('import:run', importTemplate),
  'imports.get': read('import:run', importGet),
  'imports.rows': read('import:run', importRows),

  // Setup
  'sites.create': write('settings:manage', createSiteOperation, { refuse: refuseDefault }),
  'sites.update': write('settings:manage', guardedUpdateSite),
  'areas.create': write('settings:manage', createAreaOperation),
  'areas.update': write('settings:manage', guardedUpdateArea),
  'labor_classes.create': write('settings:manage', createLaborClassOperation, { refuse: refuseDefault }),
  'labor_classes.update': write('settings:manage', guardedUpdateLaborClass),
  'agencies.create': write('person:manage', guardedCreateAgency),
  'agencies.update': write('person:manage', guardedUpdateAgency),

  // People
  'people.create': write('person:manage', createOnePerson, { refuse: refuseNewPerson }),
  'people.create_many': write('person:manage', createManyPeople, {
    records: (data) => data.people.length,
    refuse: (data) => data.people.map(refuseNewPerson).find((refusal) => refusal !== null) ?? null,
  }),
  'people.update': write('person:manage', updateOnePerson),
  'people.update_many': write('person:manage', updateManyPeople, { records: (data) => data.people.length }),

  // The working schedule. Nobody is told until a person sends the week in Crew.
  'templates.create': write('schedule:draft', createTemplateOperation, { refuse: refuseDefault }),
  'templates.update': write('schedule:draft', guardedUpdateTemplate),
  'shifts.add_from_templates': write('schedule:draft', addFromTemplatesOperation),
  'shifts.create': write('schedule:draft', createShiftOperation),
  'shifts.update': write('schedule:draft', updateShiftOperation, {
    refuse: (data) => (data.note === undefined ? null : NO_NOTE),
  }),
  'shifts.assign': write('schedule:draft', assignPersonOperation, { refuse: refuseReason }),
  'shifts.assign_crew': write('schedule:draft', assignCrewOperation, {
    records: (data) => data.personIds.length,
    refuse: refuseReason,
  }),
  'schedule.copy_last_week': write('schedule:draft', copyLastWeekOperation),

  // The People import
  'imports.create': write('import:run', importCreate),
  'imports.add_rows': write('import:run', importAddRows, {
    records: (data) => Math.ceil(data.rows.length / ROWS_PER_RECORD),
  }),
  'imports.check': write('import:run', importCheck, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.commit': write('import:run', importCommit, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.undo': write('import:run', importUndo, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.discard': write('import:run', importDiscard),
};
