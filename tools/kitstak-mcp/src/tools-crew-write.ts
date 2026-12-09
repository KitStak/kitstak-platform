/**
 * Crew write tools: setup (sites, areas, labor classes, agencies), people, and the working schedule.
 * Nothing here sends a schedule or a message to anyone, and nothing sets pay, private details, PINs,
 * badges, logins or roles: those stay in Crew.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  CrewLookup,
  type CrewAgency,
  type CrewApi,
  type CrewArea,
  type CrewLaborClass,
  type CrewPerson,
  type CrewSite,
  type CrewTemplate,
} from './crew-api.js';
import { brief, dayArg, namedArg } from './pulse-values.js';
import { assertSome } from './tools-projects-write.js';
import { personArg, shownPerson, shownTemplate, weekdayArg, weekdayNumber } from './tools-crew-read.js';
import { CHANGE, dryRunArg, Refusal, WRITE, type Runner } from './write-run.js';

const MAX_PEOPLE = 50;
const codeArg = z
  .string()
  .trim()
  .regex(/^\S{1,20}$/, 'No spaces, 20 characters at most.');
const nameArg = z.string().trim().min(1).max(80);
const timeArg = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use a time like 06:00.');
const minutesArg = z.number().int().min(0).max(240);
const headcountArg = z.number().int().min(1).max(200);
const changeArg = (what: string) =>
  namedArg(what)
    .optional()
    .describe(`Code or name of the ${what.toLowerCase()} to change. Leave it out to make a new one.`);

const personFields = {
  preferred_name: z.string().trim().max(80).nullable().optional(),
  kind: z.enum(['employee', 'temp', 'seasonal']).optional(),
  status: z.enum(['active', 'on_leave', 'ended']).optional().describe('Ended needs end_date.'),
  site: namedArg('Site')
    .optional()
    .describe('Home site. A new person goes to the default site when it is left out.'),
  area: namedArg('Area').nullable().optional().describe('Usual area, at the home site.'),
  labor_class: namedArg('Labor class').nullable().optional(),
  lead: personArg.nullable().optional().describe('Employee number of the person who leads them.'),
  agency: namedArg('Agency').nullable().optional().describe('Temps only.'),
  agency_person_id: z.string().trim().max(80).nullable().optional(),
  start_date: dayArg.nullable().optional(),
  end_date: dayArg.nullable().optional(),
  language: z.enum(['en', 'es']).optional(),
  email: z.string().trim().max(254).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
};
const newPersonArg = z.object({
  number: personArg.optional().describe('Employee number. Crew makes one, like T-1001, when it is left out.'),
  first_name: nameArg,
  last_name: nameArg,
  ...personFields,
  same_name_ok: z
    .boolean()
    .optional()
    .describe('True: yes, this is another person with a name that is in Crew.'),
});
const personChangeArg = z.object({
  person: personArg.describe('Employee number of the person to change.'),
  number: personArg.optional().describe('A new employee number.'),
  first_name: nameArg.optional(),
  last_name: nameArg.optional(),
  ...personFields,
});

type Fields = { [K in keyof typeof personFields]?: z.infer<(typeof personFields)[K]> };

interface Made {
  readonly id: string;
  readonly number: string;
}

export function registerCrewSetupTools(server: McpServer, api: CrewApi, run: Runner): void {
  const needNew = (values: Readonly<Record<string, unknown>>) => {
    const missing = Object.entries(values).flatMap(([name, value]) => (value === undefined ? [name] : []));
    if (missing.length > 0) throw new Refusal(`A new one needs ${missing.join(', ')}.`);
  };

  server.registerTool(
    'crew_save_site',
    {
      title: 'Add or change a Crew site',
      description:
        'Add a site to Crew, or change the code or name of one. The time zone, the first day of the week and which site is the default are changed in Crew.',
      inputSchema: {
        change: changeArg('Site'),
        code: codeArg.optional(),
        name: nameArg.optional(),
        time_zone: z.string().max(64).optional().describe('New site only, like America/Chicago.'),
        week_starts: weekdayArg.optional().describe('New site only.'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_save_site', args, async (save) => {
        const { code, name, time_zone, week_starts } = args;
        if (!args.change) {
          needNew({ code, name, time_zone, week_starts });
          await save((dry) =>
            api.write(
              'sites.create',
              { code, name, timezone: time_zone, weekStart: weekdayNumber(week_starts!) },
              dry,
            ),
          );
          return { action: 'made', code, name };
        }
        if (time_zone !== undefined || week_starts !== undefined)
          throw new Refusal('The time zone and the first day of the week of a site are changed in Crew.');
        assertSome({ code, name });
        const before = await new CrewLookup(api).site(args.change);
        const after = await save((dry) =>
          api.write<CrewSite>(
            'sites.update',
            { siteId: before.id, version: before.version, patch: { code, name } },
            dry,
          ),
        );
        return {
          action: 'changed',
          before: { code: before.code, name: before.name },
          after: { code: after.code, name: after.name },
        };
      }),
  );

  server.registerTool(
    'crew_save_area',
    {
      title: 'Add or change a Crew area',
      description: 'Add an area to a site in Crew, or change the code or name of one.',
      inputSchema: {
        site: namedArg('Site'),
        change: changeArg('Area'),
        code: codeArg.optional(),
        name: nameArg.optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_save_area', args, async (save) => {
        const look = new CrewLookup(api);
        const site = await look.site(args.site);
        const { code, name } = args;
        if (!args.change) {
          needNew({ code, name });
          await save((dry) => api.write('areas.create', { siteId: site.id, code, name }, dry));
          return { action: 'made', site: site.name, code, name };
        }
        assertSome({ code, name });
        const before = await look.area(site.id, args.change);
        const after = await save((dry) =>
          api.write<CrewArea>('areas.update', { areaId: before.id, patch: { code, name } }, dry),
        );
        return {
          action: 'changed',
          site: site.name,
          before: { code: before.code, name: before.name },
          after: { code: after.code, name: after.name },
        };
      }),
  );

  server.registerTool(
    'crew_save_labor_class',
    {
      title: 'Add or change a Crew labor class',
      description:
        'Add a labor class to Crew, or change one. Which one is the default is changed in Crew. A class that comes from Pulse is changed in Pulse.',
      inputSchema: {
        change: changeArg('Labor class'),
        code: codeArg.optional(),
        name: nameArg.optional(),
        kind: z.enum(['employee', 'temp_agency']).optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_save_labor_class', args, async (save) => {
        const { code, name, kind } = args;
        if (!args.change) {
          needNew({ code, name, kind });
          await save((dry) => api.write('labor_classes.create', { code, name, kind }, dry));
          return { action: 'made', code, name, kind };
        }
        assertSome({ code, name, kind });
        const before = await new CrewLookup(api).laborClass(args.change);
        const after = await save((dry) =>
          api.write<CrewLaborClass>(
            'labor_classes.update',
            { classId: before.id, patch: { code, name, kind } },
            dry,
          ),
        );
        const shown = (entry: CrewLaborClass) => ({ code: entry.code, name: entry.name, kind: entry.kind });
        return { action: 'changed', before: shown(before), after: shown(after) };
      }),
  );

  server.registerTool(
    'crew_save_agency',
    {
      title: 'Add or change a temp agency',
      description:
        'Add a temp agency to Crew, or change its name, email or phone. A company that another app uses too (Ledger) is changed in Crew.',
      inputSchema: {
        change: namedArg('Agency')
          .optional()
          .describe('Name of the agency to change. Leave it out to make a new one.'),
        name: z.string().trim().min(1).max(120).optional(),
        email: z.string().trim().max(254).nullable().optional(),
        phone: z.string().trim().max(40).nullable().optional(),
        notes: z.string().trim().max(2000).optional().describe('New agency only.'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_save_agency', args, async (save) => {
        const { name, email, phone, notes } = args;
        if (!args.change) {
          needNew({ name });
          await save((dry) => api.write('agencies.create', { name, email, phone, notes }, dry));
          return { action: 'made', ...brief({ name, email, phone, notes }) };
        }
        if (notes !== undefined) throw new Refusal('The notes of an agency are changed in Crew.');
        assertSome({ name, email, phone });
        const before = await new CrewLookup(api).agency(args.change);
        const after = await save((dry) =>
          api.write<CrewAgency>(
            'agencies.update',
            { vendorId: before.id, patch: { name, email, phone } },
            dry,
          ),
        );
        const shown = (agency: CrewAgency) => ({
          name: agency.name,
          email: agency.email,
          phone: agency.phone,
        });
        return { action: 'changed', before: shown(before), after: shown(after) };
      }),
  );
}

export function registerCrewPeopleTools(server: McpServer, api: CrewApi, run: Runner): void {
  /** `undefined` stays out of the request, `null` clears. */
  async function fieldsOf(look: CrewLookup, args: Fields, homeSiteId: string | undefined) {
    const site = args.site === undefined ? undefined : await look.site(args.site);
    const at =
      site?.id ??
      homeSiteId ??
      (args.area ? (await look.sites()).find((entry) => entry.isDefault)?.id : undefined);
    const idOf = async (
      wanted: string | null | undefined,
      find: (name: string) => Promise<{ readonly id: string }>,
    ) => (wanted === undefined || wanted === null ? wanted : (await find(wanted)).id);
    return {
      preferredName: args.preferred_name,
      kind: args.kind,
      status: args.status,
      homeSiteId: site?.id,
      usualAreaId: await idOf(args.area, (name) => look.area(at ?? '', name)),
      laborClassId: await idOf(args.labor_class, (name) => look.laborClass(name)),
      leadPersonId: await idOf(args.lead, (number) => look.person(number)),
      agencyVendorId: await idOf(args.agency, (name) => look.agency(name)),
      agencyRef: args.agency_person_id,
      startDate: args.start_date,
      endDate: args.end_date,
      language: args.language,
      email: args.email,
      phone: args.phone,
    };
  }

  server.registerTool(
    'crew_add_people',
    {
      title: 'Add people to Crew',
      description: `Add up to ${MAX_PEOPLE} people to Crew: all of them or none. A name that is in Crew is refused unless same_name_ok is true. For many people use crew_import_check. Pay, emergency contacts, notes, PINs, badges and logins are set in Crew.`,
      inputSchema: { people: z.array(newPersonArg).min(1).max(MAX_PEOPLE), dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('crew_add_people', args, async (save) => {
        const look = new CrewLookup(api);
        const people: unknown[] = [];
        for (const entry of args.people) {
          const fields = await fieldsOf(look, entry, undefined);
          people.push({
            person: {
              ...fields,
              number: entry.number,
              firstName: entry.first_name,
              lastName: entry.last_name,
              kind: entry.kind ?? (entry.agency ? 'temp' : 'employee'),
              status: entry.status ?? 'active',
              language: entry.language ?? 'en',
            },
            sameNameOk: entry.same_name_ok,
          });
        }
        const made = await save((dry) => api.write<readonly Made[]>('people.create_many', { people }, dry));
        return {
          added: made.length,
          people: made.map((row, index) => ({
            number: row.number,
            name: `${args.people[index]!.first_name} ${args.people[index]!.last_name}`,
          })),
        };
      }),
  );

  server.registerTool(
    'crew_update_people',
    {
      title: 'Change Crew people',
      description: `Change up to ${MAX_PEOPLE} people in Crew by employee number: all of them or none. Only the fields you give change, and null clears one. To end someone give status ended and end_date. To move someone to another site give their area there too, or area null. Nobody is removed.`,
      inputSchema: { people: z.array(personChangeArg).min(1).max(MAX_PEOPLE), dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_update_people', args, async (save) => {
        const look = new CrewLookup(api);
        const before: CrewPerson[] = [];
        const people: { personId: string; version: number | undefined; patch: Record<string, unknown> }[] =
          [];
        for (const entry of args.people) {
          const current = await api.read<CrewPerson>('people.get', {
            personId: (await look.person(entry.person)).id,
          });
          const patch = {
            ...(await fieldsOf(look, entry, current.homeSiteId)),
            number: entry.number,
            firstName: entry.first_name,
            lastName: entry.last_name,
          };
          assertSome(patch);
          before.push(current);
          people.push({ personId: current.id, version: current.version, patch });
        }
        if (new Set(people.map((entry) => entry.personId)).size !== people.length)
          throw new Refusal('The same person is in the list twice.');
        const after = await save((dry) =>
          api.write<readonly CrewPerson[]>('people.update_many', { people }, dry),
        );
        return {
          changed: after.length,
          people: after.map((person, index) => ({
            before: shownPerson(before[index]!),
            after: shownPerson(person),
            ...(args.people[index]!.email !== undefined && { email_set: args.people[index]!.email }),
            ...(args.people[index]!.phone !== undefined && { phone_set: args.people[index]!.phone }),
          })),
        };
      }),
  );
}

export function registerCrewScheduleTools(server: McpServer, api: CrewApi, run: Runner): void {
  const NOT_SENT = 'Nobody is told. A person sends the week in Crew.';
  const weekArgs = { site: namedArg('Site'), week: dayArg.describe('Any day in the week.') };
  const datesArg = z
    .array(dayArg)
    .min(1)
    .max(7)
    .optional()
    .describe('Only these days. Default: every day the template has.');

  server.registerTool(
    'crew_save_shift_template',
    {
      title: 'Add or change a shift template',
      description:
        'Add a shift template to a site in Crew, or change one. Shifts that were made from it stay as they are.',
      inputSchema: {
        site: namedArg('Site'),
        change: changeArg('Template'),
        code: codeArg.optional(),
        name: nameArg.optional(),
        start: timeArg.optional(),
        end: timeArg.optional().describe('At or before start: the next day.'),
        unpaid_break_minutes: minutesArg.optional(),
        paid_break_minutes: minutesArg.optional(),
        days: z.array(weekdayArg).min(1).max(7).optional(),
        people: headcountArg.optional().describe('How many people a shift needs.'),
        area: namedArg('Area').nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_save_shift_template', args, async (save) => {
        const look = new CrewLookup(api);
        const site = await look.site(args.site);
        const fields = {
          code: args.code,
          name: args.name,
          startTime: args.start,
          endTime: args.end,
          unpaidBreakMinutes: args.unpaid_break_minutes,
          paidBreakMinutes: args.paid_break_minutes,
          weekdays: args.days?.map(weekdayNumber),
          defaultHeadcount: args.people,
          areaId:
            args.area === undefined || args.area === null
              ? args.area
              : (await look.area(site.id, args.area)).id,
        };
        if (!args.change) {
          const missing = (
            ['code', 'name', 'start', 'end', 'unpaid_break_minutes', 'days', 'people'] as const
          ).filter((name) => args[name] === undefined);
          if (missing.length > 0) throw new Refusal(`A new template needs ${missing.join(', ')}.`);
          await save((dry) => api.write('templates.create', { siteId: site.id, ...fields }, dry));
          return {
            action: 'made',
            ...brief({
              site: site.name,
              code: args.code,
              name: args.name,
              start: args.start,
              end: args.end,
              days: args.days?.join(' '),
              people: args.people,
            }),
          };
        }
        assertSome(fields);
        const before = await look.template(site.id, args.change);
        const after = await save((dry) =>
          api.write<CrewTemplate>('templates.update', { templateId: before.id, patch: fields }, dry),
        );
        return { action: 'changed', before: shownTemplate(before), after: shownTemplate(after) };
      }),
  );

  server.registerTool(
    'crew_add_shifts_from_templates',
    {
      title: 'Build a week from shift templates',
      description: `Add one shift per template and day to a site week in Crew. A template that has its shift on a day is skipped. ${NOT_SENT}`,
      inputSchema: {
        ...weekArgs,
        templates: z
          .array(namedArg('Template'))
          .min(1)
          .max(50)
          .optional()
          .describe('Default: every template of the site.'),
        dates: datesArg,
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crew_add_shifts_from_templates', args, async (save) => {
        const look = new CrewLookup(api);
        const site = await look.site(args.site);
        const templateIds =
          args.templates &&
          (await Promise.all(args.templates.map((name) => look.template(site.id, name)))).map(
            (template) => template.id,
          );
        const done = await save((dry) =>
          api.write<Record<string, unknown>>(
            'shifts.add_from_templates',
            { siteId: site.id, weekStart: args.week, templateIds, dates: args.dates },
            dry,
          ),
        );
        return { site: site.name, week: args.week, ...done };
      }),
  );

  server.registerTool(
    'crew_add_shift',
    {
      title: 'Add one shift',
      description: `Add one shift on one date in Crew, from a template or with its own times. ${NOT_SENT}`,
      inputSchema: {
        site: namedArg('Site'),
        date: dayArg,
        template: namedArg('Template').optional(),
        start: timeArg.optional(),
        end: timeArg.optional(),
        unpaid_break_minutes: minutesArg.optional(),
        people: headcountArg.optional(),
        area: namedArg('Area').optional(),
        note: z.string().trim().max(500).optional(),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crew_add_shift', args, async (save) => {
        const look = new CrewLookup(api);
        const site = await look.site(args.site);
        const made = await save(async (dry) =>
          api.write<{ id: string }>(
            'shifts.create',
            {
              siteId: site.id,
              workDate: args.date,
              templateId: args.template && (await look.template(site.id, args.template)).id,
              startTime: args.start,
              endTime: args.end,
              unpaidBreakMinutes: args.unpaid_break_minutes,
              headcount: args.people,
              areaId: args.area && (await look.area(site.id, args.area)).id,
              note: args.note,
            },
            dry,
          ),
        );
        return { site: site.name, date: args.date, ...(args.dry_run === false && { shift_id: made.id }) };
      }),
  );

  server.registerTool(
    'crew_change_shift',
    {
      title: 'Change one shift',
      description: `Change the times, break, number of people, area or lead of a shift in Crew. Give the version from crew_get_schedule. The note is changed in Crew. ${NOT_SENT}`,
      inputSchema: {
        shift_id: z.string().describe('From crew_get_schedule.'),
        version: z.number().int().min(1),
        start: timeArg.optional(),
        end: timeArg.optional(),
        unpaid_break_minutes: minutesArg.optional(),
        people: headcountArg.optional(),
        site: namedArg('Site').optional().describe('Needed with area.'),
        area: namedArg('Area').nullable().optional(),
        lead: personArg.nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('crew_change_shift', args, async (save) => {
        const look = new CrewLookup(api);
        if (args.area && !args.site) throw new Refusal('Give the site of the area too.');
        const patch = {
          startTime: args.start,
          endTime: args.end,
          unpaidBreakMinutes: args.unpaid_break_minutes,
          headcount: args.people,
          areaId: args.area ? (await look.area((await look.site(args.site!)).id, args.area)).id : args.area,
          leadPersonId: args.lead ? (await look.person(args.lead)).id : args.lead,
        };
        assertSome(patch);
        const done = await save((dry) =>
          api.write<{ id: string; version: number }>(
            'shifts.update',
            { shiftId: args.shift_id, version: args.version, ...patch },
            dry,
          ),
        );
        return { shift_id: done.id, version: done.version };
      }),
  );

  server.registerTool(
    'crew_assign_person',
    {
      title: 'Put one person on a shift',
      description: `Put one person on one shift in Crew. Shows the warnings Crew has (hours, overlaps). Someone who needs a reason is put on in Crew. ${NOT_SENT}`,
      inputSchema: {
        shift_id: z.string().describe('From crew_get_schedule.'),
        person: personArg,
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crew_assign_person', args, async (save) => {
        const person = await new CrewLookup(api).person(args.person);
        const done = await save((dry) =>
          api.write<{ warnings: readonly { text: string }[] }>(
            'shifts.assign',
            { shiftId: args.shift_id, personId: person.id },
            dry,
          ),
        );
        return {
          person: `${person.firstName} ${person.lastName} (${person.number})`,
          warnings: done.warnings.map((warning) => warning.text),
        };
      }),
  );

  server.registerTool(
    'crew_assign_crew',
    {
      title: 'Put people on a template for a week',
      description: `Put people on the shifts of one template for a site week in Crew. Shifts that are missing are made, and grow to fit. People who need a reason are left off (needReason counts them) and are put on in Crew. ${NOT_SENT}`,
      inputSchema: {
        ...weekArgs,
        template: namedArg('Template'),
        people: z.array(personArg).min(1).max(MAX_PEOPLE),
        dates: datesArg,
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('crew_assign_crew', args, async (save) => {
        const look = new CrewLookup(api);
        const site = await look.site(args.site);
        const template = await look.template(site.id, args.template);
        const people: CrewPerson[] = [];
        for (const number of args.people) people.push(await look.person(number));
        const done = await save((dry) =>
          api.write<Record<string, unknown>>(
            'shifts.assign_crew',
            {
              siteId: site.id,
              weekStart: args.week,
              templateId: template.id,
              personIds: people.map((person) => person.id),
              dates: args.dates,
            },
            dry,
          ),
        );
        return {
          site: site.name,
          week: args.week,
          template: template.code,
          people: people.map((person) => `${person.firstName} ${person.lastName} (${person.number})`),
          ...done,
        };
      }),
  );

  server.registerTool(
    'crew_copy_last_week',
    {
      title: 'Copy last week to a week',
      description: `Copy the shifts and people of the week before into an empty site week in Crew. A week that has shifts is refused. ${NOT_SENT}`,
      inputSchema: { ...weekArgs, dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('crew_copy_last_week', args, async (save) => {
        const site = await new CrewLookup(api).site(args.site);
        const done = await save((dry) =>
          api.write<Record<string, unknown>>(
            'schedule.copy_last_week',
            { siteId: site.id, weekStart: args.week },
            dry,
          ),
        );
        return { site: site.name, week: args.week, ...done };
      }),
  );
}
