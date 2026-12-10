/**
 * Crew read tools. They go through the Crew agent endpoint as the token's owner. Pay, contact details,
 * private details and PINs are never in the answers: the endpoint does not send them.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CrewLookup, type CrewApi, type CrewPerson, type CrewTemplate } from './crew-api.js';
import { brief, dayArg, namedArg } from './pulse-values.js';
import { answer, READ } from './write-run.js';

export const personArg = z.string().trim().min(1).max(40).describe('Employee number.');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const weekdayArg = z.enum(DAYS);
export const weekdayNumber = (day: (typeof DAYS)[number]): number => DAYS.indexOf(day);
const hhmm = (time: string) => time.slice(0, 5);

export const shownPerson = (person: CrewPerson) =>
  brief({
    number: person.number,
    name: `${person.firstName} ${person.lastName}`,
    goes_by: person.preferredName,
    kind: person.kind,
    status: person.status,
    site: person.homeSiteName,
    area: person.usualAreaName,
    labor_class: person.laborClassName,
    lead: person.leadName,
    agency: person.agencyName,
    agency_person_id: person.agencyRef,
    start_date: person.startDate,
    end_date: person.endDate,
    language: person.language,
  });

export const shownTemplate = (template: CrewTemplate) =>
  brief({
    code: template.code,
    name: template.name,
    site: template.siteName,
    area: template.areaName,
    start: hhmm(template.startTime),
    end: hhmm(template.endTime),
    unpaid_break_minutes: template.unpaidBreakMinutes,
    days: template.weekdays.map((day) => DAYS[day]).join(' '),
    people: template.defaultHeadcount,
  });

interface Week {
  readonly site: { readonly code: string; readonly name: string };
  readonly weekStart: string;
  readonly state: {
    readonly status: string;
    readonly publishCount: number;
    readonly changedSincePublish: boolean;
  };
  readonly pendingRequests: number;
  readonly shifts: readonly {
    readonly id: string;
    readonly version: number;
    readonly workDate: string;
    readonly timeLabel: string;
    readonly unpaidBreakMinutes: number;
    readonly headcount: number;
    readonly openSlots: number;
    readonly areaName: string | null;
    readonly templateCode: string | null;
    readonly note: string | null;
    readonly assignments: readonly {
      readonly personName: string;
      readonly personNumber: string;
      readonly warnings: readonly { readonly text: string }[] | null;
    }[];
  }[];
}

export function registerCrewReadTools(server: McpServer, api: CrewApi): void {
  server.registerTool(
    'crew_get_setup',
    {
      title: 'Get Crew setup',
      description:
        'The sites with their areas, labor classes, temp agencies and shift templates of this organization in Crew. Read this before you write to Crew.',
      inputSchema: {},
      annotations: READ,
    },
    () =>
      answer(async () => {
        const look = new CrewLookup(api);
        const [sites, classes, agencies, templates] = await Promise.all([
          look.sites(),
          look.laborClasses(),
          look.agencies(),
          look.templates(),
        ]);
        return {
          sites: sites.map((site) => ({
            ...brief({
              code: site.code,
              name: site.name,
              time_zone: site.timezone,
              week_starts: DAYS[site.weekStart],
              default: site.isDefault || null,
              people: site.peopleCount,
            }),
            areas: site.areas.map((area) => ({ code: area.code, name: area.name, people: area.peopleCount })),
          })),
          labor_classes: classes.map((entry) =>
            brief({
              code: entry.code,
              name: entry.name,
              kind: entry.kind,
              default: entry.isDefault || null,
              edited_in_pulse: entry.fromPulse || null,
              people: entry.peopleCount,
            }),
          ),
          agencies: agencies.map((agency) =>
            brief({
              name: agency.name,
              email: agency.email,
              phone: agency.phone,
              also_used_by: agency.kinds.length > 1 ? 'other apps' : null,
              active_people: agency.activePeople,
            }),
          ),
          shift_templates: templates.map(shownTemplate),
        };
      }),
  );

  server.registerTool(
    'crew_list_people',
    {
      title: 'List Crew people',
      description:
        'People in Crew, by name, number, site, kind, status, agency or labor class. No pay, contact or private details. Default: everyone who has not ended.',
      inputSchema: {
        search: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .optional()
          .describe('Part of a name, a number or an agency person id.'),
        site: namedArg('Site').optional(),
        kind: z.enum(['employee', 'temp', 'seasonal']).optional(),
        status: z.enum(['current', 'active', 'on_leave', 'ended', 'all']).optional(),
        agency: namedArg('Agency').optional(),
        labor_class: namedArg('Labor class').optional(),
        limit: z.number().int().min(1).max(1000).optional().describe('Default 200.'),
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const look = new CrewLookup(api);
        const limit = args.limit ?? 200;
        const people = await api.read<readonly CrewPerson[]>('people.list', {
          q: args.search,
          siteId: args.site && (await look.site(args.site)).id,
          kind: args.kind,
          status: args.status,
          agencyId: args.agency && (await look.agency(args.agency)).id,
          laborClassId: args.labor_class && (await look.laborClass(args.labor_class)).id,
          limit,
        });
        return {
          people: people.map(shownPerson),
          ...(people.length === limit && {
            more: `There may be more than ${limit}. Narrow the search, or raise limit.`,
          }),
        };
      }),
  );

  server.registerTool(
    'crew_get_person',
    {
      title: 'Get one Crew person',
      description: 'One person in Crew by employee number. No pay, contact or private details.',
      inputSchema: { person: personArg },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const { id } = await new CrewLookup(api).person(args.person);
        return shownPerson(await api.read<CrewPerson>('people.get', { personId: id }));
      }),
  );

  server.registerTool(
    'crew_get_schedule',
    {
      title: 'Get a Crew schedule week',
      description:
        'The shifts and people of one site week, as it is being built. Says whether the week was sent to people, and whether it changed since.',
      inputSchema: {
        site: namedArg('Site').optional().describe('Default: the default site.'),
        week: dayArg.optional().describe('Any day in the week. Default: this week.'),
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const siteId = args.site && (await new CrewLookup(api).site(args.site)).id;
        const week = await api.read<Week>('schedule.week', { siteId, week: args.week });
        return {
          site: week.site.name,
          week_start: week.weekStart,
          sent: week.state.publishCount > 0,
          changed_since_sent: week.state.changedSincePublish,
          requests_waiting: week.pendingRequests,
          shifts: week.shifts.map((shift) => ({
            ...brief({
              shift_id: shift.id,
              version: shift.version,
              date: shift.workDate,
              time: shift.timeLabel,
              template: shift.templateCode,
              area: shift.areaName,
              people_needed: shift.headcount,
              open: shift.openSlots,
              note: shift.note,
            }),
            people: shift.assignments.map((entry) =>
              brief({
                number: entry.personNumber,
                name: entry.personName,
                warnings: entry.warnings?.length ? entry.warnings.map((warning) => warning.text) : null,
              }),
            ),
          })),
        };
      }),
  );
}
