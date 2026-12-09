/**
 * Pulse setup tools: clients, sites, job types, labor classes and rates, items and services. One tool
 * per kind: with `change` it edits that one, without it makes a new one.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Coded, PulseApi, RateInfo } from './pulse-api.js';
import { optional } from './projects-values.js';
import { assertSome } from './tools-projects-write.js';
import {
  amountArg,
  basisPointsOf,
  centsNumber,
  centsOrNull,
  dayArg,
  dollars,
  moneyArg,
  namedArg,
  numberOrNull,
  priceArg,
  priceOrNull,
  PulseLookup,
} from './pulse-values.js';
import { CHANGE, dryRunArg, Refusal, type Runner } from './write-run.js';

const nameArg = (max: number) => z.string().trim().min(1).max(max);
const codeArg = z
  .string()
  .trim()
  .regex(/^[^\s,;]{1,40}$/, 'No spaces or commas.')
  .optional();
const partsArg = z.enum(['us', 'client']).nullable().optional().describe('Who supplies the parts.');
const percentArg = amountArg.describe('Percent, like 12.5.');
const changeArg = (what: string) =>
  namedArg(what)
    .optional()
    .describe(`Code or name of the ${what.toLowerCase()} to change. Leave it out to make a new one.`);

export function registerPulseSetupTools(server: McpServer, api: PulseApi, run: Runner): void {
  /** A new record needs a name; a change needs something to change. */
  function need(isNew: boolean, name: string | undefined, patch: Readonly<Record<string, unknown>>): void {
    if (isNew && name === undefined) throw new Refusal('Give the name of the new one.');
    if (!isNew) assertSome(patch);
  }
  const shown = (isNew: boolean, row: Coded) => ({
    action: isNew ? 'made' : 'changed',
    code: row.code,
    name: row.name,
  });

  server.registerTool(
    'pulse_save_client',
    {
      title: 'Add or change a Pulse client',
      description:
        'Add a client to Pulse, or change one. A name close to one that is there is refused unless new_anyway is true. Look with pulse_list_clients first.',
      inputSchema: {
        change: changeArg('Client'),
        name: nameArg(200).optional(),
        code: codeArg,
        status: z.enum(['active', 'inactive']).optional(),
        contact_name: z.string().max(200).nullable().optional(),
        contact_email: z.string().max(200).nullable().optional(),
        phone: z.string().max(60).nullable().optional(),
        target_margin: percentArg.nullable().optional(),
        payment_terms_days: z.number().int().min(0).max(3650).nullable().optional(),
        parts_owner: partsArg,
        notes: z.string().max(5000).nullable().optional(),
        new_anyway: z.boolean().optional().describe('True: yes, this is another client with a close name.'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_client', args, async (save) => {
        const patch = {
          name: args.name,
          code: args.code,
          status: args.status,
          contactName: args.contact_name,
          contactEmail: args.contact_email,
          phone: args.phone,
          targetMarginBp: optional(args.target_margin, basisPointsOf),
          paymentTermsDays: args.payment_terms_days,
          partsOwner: args.parts_owner,
          notes: args.notes,
        };
        need(!args.change, args.name, patch);
        const confirmNew = args.new_anyway;
        if (!args.change)
          return shown(
            true,
            await save((dry) => api.write<Coded>('clients.create', { ...patch, confirmNew }, dry)),
          );
        const before = await new PulseLookup(api).client(args.change);
        return shown(
          false,
          await save((dry) =>
            api.write<Coded>(
              'clients.update',
              { clientId: before.id, patch, version: before.version, confirmNew },
              dry,
            ),
          ),
        );
      }),
  );

  server.registerTool(
    'pulse_save_site',
    {
      title: 'Add or change a Pulse site',
      description:
        'Add a site to Pulse, or change its name or code. The time zone and which site is the default are changed in Pulse.',
      inputSchema: {
        change: changeArg('Site'),
        name: nameArg(120).optional(),
        code: codeArg,
        time_zone: z.string().max(64).optional().describe('New site only, like America/Chicago.'),
        archived: z.boolean().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_site', args, async (save) => {
        const patch = { name: args.name, code: args.code, archived: args.archived };
        if (args.change && args.time_zone) throw new Refusal('The time zone of a site is changed in Pulse.');
        need(!args.change, args.name, patch);
        if (!args.change) {
          if (!args.time_zone) throw new Refusal('Give the time zone of the new site, like America/Chicago.');
          if (args.archived !== undefined) throw new Refusal('A new site is not archived.');
          return shown(
            true,
            await save((dry) =>
              api.write<Coded>(
                'sites.create',
                { name: args.name, code: args.code, timezone: args.time_zone },
                dry,
              ),
            ),
          );
        }
        const before = await new PulseLookup(api).site(args.change);
        return shown(
          false,
          await save((dry) => api.write<Coded>('sites.update', { siteId: before.id, patch }, dry)),
        );
      }),
  );

  server.registerTool(
    'pulse_save_job_type',
    {
      title: 'Add or change a Pulse job type',
      description: 'Add a job type to Pulse, or change one.',
      inputSchema: {
        change: changeArg('Job type'),
        name: nameArg(120).optional(),
        code: codeArg,
        unit: z
          .string()
          .trim()
          .min(1)
          .max(30)
          .optional()
          .describe('What one finished unit is called, like kit.'),
        pricing: z.enum(['per_unit', 'fixed', 'hourly']).optional(),
        labor_class: namedArg('Labor class').nullable().optional(),
        pace: amountArg.nullable().optional().describe('Units one person should finish in an hour.'),
        target_margin: percentArg.nullable().optional(),
        archived: z.boolean().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_job_type', args, async (save) => {
        const look = new PulseLookup(api);
        const fields = {
          name: args.name,
          code: args.code,
          unitLabel: args.unit,
          defaultPricingModel: args.pricing,
          defaultLaborClassId: await look.idOf('laborClass', args.labor_class),
          defaultStandardUph: numberOrNull(args.pace),
          targetMarginBp: optional(args.target_margin, basisPointsOf),
        };
        need(!args.change, args.name, { ...fields, archived: args.archived });
        if (!args.change) {
          if (args.archived !== undefined) throw new Refusal('A new job type is not archived.');
          return shown(true, await save((dry) => api.write<Coded>('job_types.create', fields, dry)));
        }
        const before = await look.jobType(args.change);
        return shown(
          false,
          await save((dry) =>
            api.write<Coded>(
              'job_types.update',
              { jobTypeId: before.id, patch: { ...fields, archived: args.archived } },
              dry,
            ),
          ),
        );
      }),
  );

  server.registerTool(
    'pulse_save_labor_class',
    {
      title: 'Add or change a Pulse labor class',
      description:
        'Add a labor class to Pulse, or change one. Its rates are saved with pulse_save_labor_rate. Which class is the default is changed in Pulse.',
      inputSchema: {
        change: changeArg('Labor class'),
        name: nameArg(120).optional(),
        code: codeArg,
        kind: z.enum(['employee', 'temp_agency']).optional(),
        archived: z.boolean().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_labor_class', args, async (save) => {
        const fields = { name: args.name, code: args.code, kind: args.kind };
        need(!args.change, args.name, { ...fields, archived: args.archived });
        if (!args.change) {
          if (args.archived !== undefined) throw new Refusal('A new labor class is not archived.');
          return shown(true, await save((dry) => api.write<Coded>('labor_classes.create', fields, dry)));
        }
        const before = await new PulseLookup(api).laborClass(args.change);
        return shown(
          false,
          await save((dry) =>
            api.write<Coded>(
              'labor_classes.update',
              { laborClassId: before.id, patch: { ...fields, archived: args.archived } },
              dry,
            ),
          ),
        );
      }),
  );

  server.registerTool(
    'pulse_save_labor_rate',
    {
      title: 'Add or change a Pulse labor rate',
      description:
        'Add a dated rate to a labor class, or change one by its rate_id (pulse_get_setup). Hours already logged from that day on, in open months, get the new cost. The dry run says how many entries and jobs that is and how much labor cost moves.',
      inputSchema: {
        labor_class: namedArg('Labor class'),
        rate_id: z.string().optional().describe('The rate to change. Leave it out to add one.'),
        from: dayArg.optional().describe('First day of the rate. Needed for a new one.'),
        wage: moneyArg.optional().describe('Dollars an hour. Needed for a new one.'),
        site: namedArg('Site').nullable().optional().describe('Only for this site. Default: every site.'),
        payroll_tax: percentArg.optional(),
        benefits: percentArg.optional(),
        other_burden: percentArg.optional(),
        overhead_per_hour: moneyArg.optional(),
        overtime_multiplier: amountArg.optional().describe('1 to 5, like 1.5.'),
        bill_rate: moneyArg.nullable().optional().describe('Dollars an hour billed.'),
        note: z.string().max(500).nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_labor_rate', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        const laborClass = await look.laborClass(args.labor_class);
        const before = args.rate_id
          ? (await api.read<readonly RateInfo[]>('labor_rates.list', { laborClassId: laborClass.id })).find(
              (rate) => rate.id === args.rate_id,
            )
          : null;
        if (before === undefined)
          throw new Refusal(
            `${laborClass.name} has no rate with that id. Read pulse_get_setup for its rates.`,
          );
        const patch = {
          siteId: await look.idOf('site', args.site),
          effectiveFrom: args.from,
          wageCents: args.wage === undefined ? undefined : centsNumber(args.wage, 'wage'),
          payrollTaxBp: args.payroll_tax === undefined ? undefined : basisPointsOf(args.payroll_tax),
          benefitsBp: args.benefits === undefined ? undefined : basisPointsOf(args.benefits),
          otherBurdenBp: args.other_burden === undefined ? undefined : basisPointsOf(args.other_burden),
          overheadPerHourCents:
            args.overhead_per_hour === undefined
              ? undefined
              : centsNumber(args.overhead_per_hour, 'overhead'),
          overtimeMultiplier:
            args.overtime_multiplier === undefined ? undefined : String(args.overtime_multiplier),
          billRateCents: centsOrNull(args.bill_rate, 'bill rate'),
          note: args.note,
        };
        if (!before && (args.from === undefined || args.wage === undefined))
          throw new Refusal('A new rate needs its first day (from) and the wage.');
        if (before) assertSome(patch);
        const saved = before
          ? await save((dry) =>
              api.write<RateInfo>(
                'labor_rates.update',
                { rateId: before.id, patch, version: before.version },
                dry,
              ),
            )
          : await save((dry) =>
              api.write<RateInfo>('labor_rates.create', { laborClassId: laborClass.id, ...patch }, dry),
            );
        // What the rate as saved means for hours that are already logged. Only known before it is saved.
        const effect =
          dryRun && saved.wageCents !== null
            ? await api.read<{
                entries: number;
                jobs: number;
                closedEntries: number;
                laborDeltaCents: number | null;
              }>('labor_rates.preview', {
                laborClassId: laborClass.id,
                siteId: saved.siteId,
                effectiveFrom: saved.effectiveFrom,
                wageCents: saved.wageCents,
                payrollTaxBp: saved.payrollTaxBp ?? undefined,
                benefitsBp: saved.benefitsBp ?? undefined,
                otherBurdenBp: saved.otherBurdenBp ?? undefined,
                overheadPerHourCents: saved.overheadPerHourCents ?? undefined,
                overtimeMultiplier: saved.overtimeMultiplier,
                rateId: before?.id,
              })
            : null;
        return {
          action: before ? 'changed' : 'made',
          labor_class: laborClass.name,
          from: saved.effectiveFrom,
          wage: dollars(saved.wageCents),
          loaded_rate: dollars(saved.loadedRateCents),
          ...(!dryRun && { rate_id: saved.id, version: saved.version }),
          ...(effect && {
            entries_that_change: effect.entries,
            jobs: effect.jobs,
            entries_in_closed_months: effect.closedEntries,
            labor_cost_change: dollars(effect.laborDeltaCents),
          }),
        };
      }),
  );

  server.registerTool(
    'pulse_save_item',
    {
      title: 'Add or change a Pulse item',
      description:
        'Add a material item to Pulse, or change one by its SKU. Look with pulse_list_items first.',
      inputSchema: {
        change: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .optional()
          .describe('SKU of the item to change. Leave it out to make a new one.'),
        sku: codeArg,
        name: nameArg(200).optional(),
        uom: z.string().trim().min(1).max(20).optional(),
        unit_cost: priceArg.optional(),
        supplied_by: partsArg,
        client: namedArg('Client').nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_item', args, async (save) => {
        const look = new PulseLookup(api);
        const fields = {
          sku: args.sku,
          name: args.name,
          uom: args.uom,
          unitCost: args.unit_cost === undefined ? undefined : priceOrNull(args.unit_cost),
          suppliedBy: args.supplied_by,
          clientId: await look.idOf('client', args.client),
        };
        need(!args.change, args.name, fields);
        if (!args.change) {
          if (!args.sku) throw new Refusal('Give the SKU of the new item.');
          const made = await save((dry) =>
            api.write<{ sku: string; name: string }>('items.create', fields, dry),
          );
          return { action: 'made', sku: made.sku, name: made.name };
        }
        const before = await look.item(args.change);
        const saved = await save((dry) =>
          api.write<{ sku: string; name: string }>(
            'items.update',
            { itemId: before.id, patch: fields, version: before.version },
            dry,
          ),
        );
        return { action: 'changed', sku: saved.sku, name: saved.name };
      }),
  );

  server.registerTool(
    'pulse_save_service',
    {
      title: 'Add or change a Pulse service',
      description: 'Add an extra service to Pulse (what you bill beside the job price), or change one.',
      inputSchema: {
        change: changeArg('Service'),
        name: nameArg(200).optional(),
        code: codeArg,
        unit: z.string().trim().min(1).max(30).optional(),
        billing: z.enum(['per_unit', 'per_hour', 'flat']).optional(),
        price: priceArg.nullable().optional(),
        cost_per_unit: priceArg.nullable().optional(),
        pace: amountArg.nullable().optional(),
        labor_class: namedArg('Labor class').nullable().optional(),
        active: z.boolean().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_service', args, async (save) => {
        const look = new PulseLookup(api);
        const fields = {
          name: args.name,
          code: args.code,
          unitLabel: args.unit,
          billing: args.billing,
          defaultPrice: priceOrNull(args.price),
          defaultCostPerUnit: priceOrNull(args.cost_per_unit),
          standardUph: numberOrNull(args.pace),
          defaultLaborClassId: await look.idOf('laborClass', args.labor_class),
          active: args.active,
        };
        need(!args.change, args.name, fields);
        if (!args.change)
          return shown(true, await save((dry) => api.write<Coded>('services.create', fields, dry)));
        const before = await look.service(args.change);
        return shown(
          false,
          await save((dry) =>
            api.write<Coded>(
              'services.update',
              { serviceId: before.id, patch: fields, version: before.version },
              dry,
            ),
          ),
        );
      }),
  );
}
