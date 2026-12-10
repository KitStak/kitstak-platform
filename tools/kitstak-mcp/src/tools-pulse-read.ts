/** Pulse read tools. They go through the Pulse agent endpoint as the token's owner, and show what that person may see. */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Coded, ItemInfo, JobInfo, PulseApi, RateInfo } from './pulse-api.js';
import { brief, dayArg, dollars, jobArg, namedArg, PulseLookup } from './pulse-values.js';
import { answer, READ, Refusal } from './write-run.js';

const MAX_ROWS = 500;

/** What `pulse_list_entries` reads, and the fields of a row worth showing. Money is in dollars. */
const ENTRIES = {
  production: {
    action: 'production.list',
    date: 'workDate',
    fields: [
      'shift',
      'unitsGood',
      'unitsScrap',
      'unitsRework',
      'headcount',
      'hours',
      'overtimeHours',
      'setupHours',
      'note',
    ],
    cents: ['laborCostCents', 'baseRevenueCents'],
  },
  indirect: {
    action: 'indirect.list',
    date: 'workDate',
    fields: ['reason', 'headcount', 'hours', 'overtimeHours', 'note'],
    cents: ['costCents'],
  },
  paid_hours: { action: 'paid_hours.list', date: 'workDate', fields: ['paidHours'], cents: ['paidCents'] },
  materials: {
    action: 'materials.list',
    date: 'usageDate',
    fields: ['itemSku', 'itemName', 'quantityUsed', 'quantityScrapped', 'unitCost', 'uom', 'lot', 'note'],
    cents: ['costCents'],
  },
  costs: {
    action: 'costs.list',
    date: 'costDate',
    fields: ['scope', 'category', 'vendor', 'reference', 'note'],
    cents: ['amountCents'],
  },
  revenue: {
    action: 'revenue.list',
    date: 'revenueDate',
    fields: ['kind', 'description', 'quantity', 'unitPrice', 'invoiceNumber', 'approved', 'note'],
    cents: ['amountCents'],
  },
  services: {
    action: 'service_entries.list',
    date: 'workDate',
    fields: ['quantity', 'unitPrice', 'headcount', 'hours', 'overtimeHours', 'note'],
    cents: ['amountCents', 'materialCents'],
  },
} as const;
export const ENTRY_KINDS = Object.keys(ENTRIES) as [keyof typeof ENTRIES, ...(keyof typeof ENTRIES)[]];

/** Filters a kind does not have. */
const NO_FILTER: Readonly<Partial<Record<keyof typeof ENTRIES, readonly ('job' | 'client' | 'site')[]>>> = {
  indirect: ['job', 'client'],
  paid_hours: ['job', 'client'],
  materials: ['client'],
  revenue: ['site'],
};

type Row = Readonly<Record<string, unknown>>;

export const shownJob = (job: JobInfo) =>
  brief({
    job: job.number,
    name: job.name,
    client: job.clientName,
    job_type: job.jobTypeName,
    site: job.siteName,
    status: job.status,
    archived: job.archivedAt ? true : null,
    pricing: job.pricingModel,
    planned_units: job.plannedUnits,
    unit: job.unitLabel,
    unit_price: job.unitPrice,
    fixed_price: dollars(job.fixedPriceCents),
    bill_rate: dollars(job.billRateCents),
    start_date: job.startDate,
    due_date: job.dueDate,
    completed_date: job.completedDate,
    po_number: job.poNumber,
  });

export function registerPulseReadTools(server: McpServer, api: PulseApi): void {
  server.registerTool(
    'pulse_get_setup',
    {
      title: 'Get Pulse setup',
      description:
        'The sites, job types, labor classes with their rates, and extra services of this organization in Pulse. Read this before you write to Pulse.',
      inputSchema: {},
      annotations: READ,
    },
    () =>
      answer(async () => {
        const [sites, jobTypes, classes, rates, services] = await Promise.all([
          api.read<readonly (Coded & { timezone: string; isDefault: boolean })[]>('sites.list'),
          api.read<readonly (Coded & { unitLabel: string; defaultPricingModel: string })[]>('job_types.list'),
          api.read<readonly (Coded & { kind: string; isDefault: boolean })[]>('labor_classes.list'),
          api.read<readonly RateInfo[]>('labor_rates.list'),
          api.read<readonly (Coded & { billing: string; defaultPrice: string | null; unitLabel: string })[]>(
            'services.list',
          ),
        ]);
        const siteName = new Map(sites.map((site) => [site.id, site.code ?? site.name]));
        return {
          sites: sites.map((site) =>
            brief({
              code: site.code,
              name: site.name,
              time_zone: site.timezone,
              default: site.isDefault || null,
            }),
          ),
          job_types: jobTypes.map((type) =>
            brief({
              code: type.code,
              name: type.name,
              unit: type.unitLabel,
              pricing: type.defaultPricingModel,
            }),
          ),
          labor_classes: classes.map((entry) => ({
            ...brief({
              code: entry.code,
              name: entry.name,
              kind: entry.kind,
              default: entry.isDefault || null,
            }),
            rates: rates
              .filter((rate) => rate.laborClassId === entry.id)
              .map((rate) =>
                brief({
                  rate_id: rate.id,
                  version: rate.version,
                  from: rate.effectiveFrom,
                  site: rate.siteId && siteName.get(rate.siteId),
                  wage: dollars(rate.wageCents),
                  loaded_rate: dollars(rate.loadedRateCents),
                  bill_rate: dollars(rate.billRateCents),
                }),
              ),
          })),
          services: services.map((service) =>
            brief({
              code: service.code,
              name: service.name,
              billing: service.billing,
              unit: service.unitLabel,
              price: service.defaultPrice,
            }),
          ),
        };
      }),
  );

  server.registerTool(
    'pulse_list_clients',
    {
      title: 'List Pulse clients',
      description: 'Clients in Pulse, by part of the name or code.',
      inputSchema: { search: z.string().max(120).optional(), include_inactive: z.boolean().optional() },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const found = await api.read<readonly (Coded & Row)[]>('clients.list', {
          q: args.search,
          includeInactive: args.include_inactive,
        });
        return {
          count: found.length,
          clients: found.slice(0, MAX_ROWS).map((row) =>
            brief({
              code: row.code,
              name: row.name,
              status: row.status,
              contact: row.contactName,
              email: row.contactEmail,
              phone: row.phone,
              open_jobs: row.openJobCount,
            }),
          ),
        };
      }),
  );

  server.registerTool(
    'pulse_list_items',
    {
      title: 'List Pulse items',
      description: 'Material items in Pulse, by part of the SKU or name.',
      inputSchema: { search: z.string().max(120).optional(), client: namedArg('Client').optional() },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const clientId = args.client ? (await new PulseLookup(api).client(args.client)).id : undefined;
        const found = await api.read<readonly ItemInfo[]>('items.list', { q: args.search, clientId });
        return {
          count: found.length,
          items: found.map((item) =>
            brief({ sku: item.sku, name: item.name, uom: item.uom, unit_cost: item.unitCost }),
          ),
        };
      }),
  );

  server.registerTool(
    'pulse_list_jobs',
    {
      title: 'List Pulse jobs',
      description: 'Jobs in Pulse, by number, name or client. Default: all that are not archived.',
      inputSchema: {
        search: z.string().max(120).optional(),
        client: namedArg('Client').optional(),
        status: z
          .array(z.enum(['planned', 'active', 'on_hold', 'completed', 'cancelled']))
          .max(5)
          .optional(),
        include_archived: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional().describe('Default 50.'),
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const clientId = args.client ? (await new PulseLookup(api).client(args.client)).id : undefined;
        const found = await api.read<readonly JobInfo[]>('jobs.list', {
          tab: 'all',
          q: args.search,
          clientId,
          status: args.status,
          includeArchived: args.include_archived,
        });
        return { count: found.length, jobs: found.slice(0, args.limit ?? 50).map(shownJob) };
      }),
  );

  server.registerTool(
    'pulse_get_job',
    {
      title: 'Get Pulse job',
      description: 'One job in Pulse: its setup, prices, quote, budget and numbers so far.',
      inputSchema: { job: jobArg },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const job = await api.job(args.job);
        return {
          ...shownJob(job),
          ...brief({ description: job.description, pinned_note: job.pinnedNote }),
          version: job.version,
          program: job.program ?? null,
          prices: job.prices ?? [],
          quote: job.quote ?? null,
          budget: job.budget ?? null,
          numbers: job.stats ?? null,
        };
      }),
  );

  server.registerTool(
    'pulse_list_entries',
    {
      title: 'List Pulse entries',
      description: `Entries in Pulse by kind and dates, newest first, at most ${MAX_ROWS}: for more, narrow the dates. Each row has the id and version needed to change it. Amounts are in dollars.`,
      inputSchema: {
        kind: z.enum(ENTRY_KINDS),
        job: jobArg.optional().describe('Job number.'),
        client: namedArg('Client').optional(),
        site: namedArg('Site').optional(),
        from: dayArg.optional(),
        to: dayArg.optional(),
        limit: z.number().int().min(1).max(MAX_ROWS).optional().describe('Default 100.'),
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const kind = ENTRIES[args.kind];
        const without = NO_FILTER[args.kind]?.find((name) => args[name] !== undefined);
        if (without) throw new Refusal(`${args.kind} entries cannot be listed by ${without}.`);
        const look = new PulseLookup(api);
        const filter = {
          jobId: await look.jobId(args.job),
          clientId: (await look.idOf('client', args.client)) ?? undefined,
          siteId: (await look.idOf('site', args.site)) ?? undefined,
          from: args.from,
          to: args.to,
          limit: args.limit ?? 100,
        };
        const reply = await api.read<
          readonly Row[] | { readonly rows: readonly Row[]; readonly truncated: boolean }
        >(kind.action, filter);
        const rows = Array.isArray(reply)
          ? (reply as readonly Row[])
          : (reply as { rows: readonly Row[] }).rows;
        const codes = async (action: string, input: unknown) =>
          new Map(
            (await api.read<readonly Coded[]>(action, input)).map((entry) => [
              entry.id,
              entry.code ?? entry.name,
            ]),
          );
        const [classes, sites] = [
          await codes('labor_classes.list', { includeArchived: true }),
          await codes('sites.list', {}),
        ];
        const named = (names: ReadonlyMap<string, string>, id: unknown) =>
          typeof id === 'string' ? (names.get(id) ?? id) : null;
        return {
          kind: args.kind,
          count: rows.length,
          there_may_be_more: rows.length >= filter.limit,
          rows: rows.map((row) => ({
            id: row.id,
            version: row.version,
            date: row[kind.date],
            ...brief({
              job: row.jobNumber,
              job_id: row.jobNumber ? null : row.jobId,
              client_id: row.jobId ? null : row.clientId,
              site: named(sites, row.siteId),
              labor_class: named(classes, row.laborClassId),
              ...Object.fromEntries(kind.fields.map((field) => [field, row[field]])),
              ...Object.fromEntries(
                kind.cents.map((field) => [
                  field.replace('Cents', ''),
                  dollars(row[field] as number | null | undefined),
                ]),
              ),
            }),
          })),
        };
      }),
  );

  server.registerTool(
    'pulse_get_day',
    {
      title: 'Get a Pulse work day',
      description:
        'The work log of one day at a site: every job that runs, what was logged, and whether the day is open.',
      inputSchema: { date: dayArg, site: namedArg('Site').optional() },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const siteId = (await new PulseLookup(api).idOf('site', args.site)) ?? undefined;
        return api.read('production.day', { date: args.date, siteId });
      }),
  );
}
