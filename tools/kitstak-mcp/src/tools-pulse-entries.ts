/**
 * Pulse entry tools: work, time, materials, costs, revenue and services. Each takes a list that is
 * saved whole or not at all. An entry with an `id` changes that one, and needs the `version` it was
 * read with.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PulseApi } from './pulse-api.js';
import { optional } from './projects-values.js';
import {
  amountArg,
  centsNumber,
  centsOrNull,
  dayArg,
  dollars,
  jobArg,
  moneyArg,
  namedArg,
  numberMaybe,
  numberOrNull,
  numberText,
  priceArg,
  priceOrNull,
  PulseLookup,
} from './pulse-values.js';
import { CHANGE, dryRunArg, Refusal, type Runner } from './write-run.js';

const MAX_ENTRIES = 100;
/** Pulse takes up to this many lines of work in one save. */
const MAX_LINES = 500;

const editArgs = {
  id: z.string().optional().describe('The entry to change (pulse_list_entries). Leave it out to add one.'),
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('The version of the entry you read. Needed with id.'),
};
const noteArg = z.string().max(1000).nullable().optional();
const hoursArg = amountArg.describe('Labor hours in all, like 12.5.');
const CLOSED = 'A closed month, and a day Pulse has locked, are refused.';
const LISTS = 'All are saved or none.';

type Row = Readonly<Record<string, unknown>>;

export function registerPulseEntryTools(server: McpServer, api: PulseApi, run: Runner): void {
  /** An edit without the version could write over a change it never saw. */
  function edit(entry: { readonly id?: string; readonly version?: number }) {
    if (entry.id !== undefined && entry.version === undefined)
      throw new Refusal('Give the version of each entry you change.');
    if (entry.id === undefined && entry.version !== undefined)
      throw new Refusal('A version goes with the id of the entry to change.');
    return { id: entry.id, version: entry.version };
  }

  /** One after another: the look-ups share what they already read. */
  async function inOrder<A, B>(list: readonly A[], map: (entry: A) => Promise<B>): Promise<B[]> {
    const out: B[] = [];
    for (const entry of list) out.push(await map(entry));
    return out;
  }

  const summary = (saved: readonly Row[], dryRun: boolean, total?: number | null) => ({
    count: saved.length,
    ...(total !== undefined && { total_amount: total }),
    // The ids of entries a dry run made do not exist after it.
    ...(!dryRun && { ids: saved.map((row) => row.id) }),
  });
  /** Null when an amount is hidden from this person or not known yet, so it never looks like zero. */
  const sumOf = (saved: readonly Row[], field: string) =>
    saved.some((row) => row[field] === null || row[field] === undefined)
      ? null
      : dollars(saved.reduce((sum, row) => sum + Number(row[field]), 0));

  /** An edit that leaves one of these out would change it, so it has to say what it is now. */
  function restate(entry: Readonly<Record<string, unknown>>, names: readonly string[]): void {
    if (entry.id === undefined) return;
    const missing = names.filter((name) => entry[name] === undefined);
    if (missing.length > 0)
      throw new Refusal(
        `To change this entry, also give ${missing.join(', ')}: what it is now, or null for none.`,
      );
  }

  server.registerTool(
    'pulse_save_production',
    {
      title: 'Save Pulse work',
      description: `Log work on jobs: units and labor hours by job, day, shift and labor class. One line per job, day, shift and labor class; a line that is there already needs its id and version. ${LISTS} Work starts a planned job. ${CLOSED}`,
      inputSchema: {
        lines: z
          .array(
            z.object({
              ...editArgs,
              job: jobArg,
              date: dayArg,
              shift: z.string().trim().min(1).max(24).optional().describe('Default day.'),
              labor_class: namedArg('Labor class').nullable().optional(),
              units_good: amountArg.optional(),
              units_scrap: amountArg.optional(),
              units_rework: amountArg.optional(),
              people: amountArg.nullable().optional(),
              hours: hoursArg.optional(),
              overtime_hours: amountArg.optional(),
              setup_hours: amountArg.optional(),
              note: noteArg,
            }),
          )
          .min(1)
          .max(MAX_LINES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_production', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        const entries = await inOrder(args.lines, async (line) => ({
          ...edit(line),
          jobId: (await look.job(line.job)).id,
          workDate: line.date,
          shift: line.shift,
          laborClassId: await look.idOf('laborClass', line.labor_class),
          unitsGood: numberMaybe(line.units_good),
          unitsScrap: numberMaybe(line.units_scrap),
          unitsRework: numberMaybe(line.units_rework),
          headcount: numberOrNull(line.people),
          hours: numberMaybe(line.hours),
          overtimeHours: numberMaybe(line.overtime_hours),
          setupHours: numberMaybe(line.setup_hours),
          note: line.note,
        }));
        const done = await save((dry) =>
          api.write<{ entries: readonly Row[]; created: number; updated: number }>(
            'production.save_many',
            { entries },
            dry,
          ),
        );
        const hours = done.entries.reduce((sum, row) => sum + Number(row.hours ?? 0), 0);
        const units = new Map<string, number>();
        for (const row of done.entries)
          units.set(
            String(row.jobNumber),
            (units.get(String(row.jobNumber)) ?? 0) + Number(row.unitsGood ?? 0),
          );
        return {
          added: done.created,
          changed: done.updated,
          total_hours: hours,
          units_good_by_job: Object.fromEntries(units),
          labor_cost: sumOf(done.entries, 'laborCostCents'),
          revenue: sumOf(done.entries, 'baseRevenueCents'),
          ...(!dryRun && { ids: done.entries.map((row) => row.id) }),
        };
      }),
  );

  server.registerTool(
    'pulse_save_indirect',
    {
      title: 'Save Pulse time off jobs',
      description: `Log paid time that is not on a job: meetings, cleanup, waiting and so on. ${LISTS} ${CLOSED}`,
      inputSchema: {
        entries: z
          .array(
            z.object({
              ...editArgs,
              date: dayArg,
              reason: z.enum(['meeting', 'training', 'cleanup', 'waiting', 'maintenance', 'break', 'other']),
              hours: hoursArg,
              overtime_hours: amountArg.optional(),
              people: amountArg.nullable().optional(),
              labor_class: namedArg('Labor class').nullable().optional(),
              site: namedArg('Site').optional(),
              note: noteArg,
            }),
          )
          .min(1)
          .max(MAX_ENTRIES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_indirect', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        const entries = await inOrder(args.entries, async (entry) => ({
          ...edit(entry),
          workDate: entry.date,
          reason: entry.reason,
          hours: numberText(entry.hours),
          overtimeHours: numberMaybe(entry.overtime_hours),
          headcount: numberOrNull(entry.people),
          laborClassId: await look.idOf('laborClass', entry.labor_class),
          siteId: (await look.idOf('site', entry.site)) ?? undefined,
          note: entry.note,
        }));
        return summary(
          await save((dry) => api.write<readonly Row[]>('indirect.save_many', { entries }, dry)),
          dryRun,
        );
      }),
  );

  server.registerTool(
    'pulse_save_paid_hours',
    {
      title: 'Save Pulse paid hours',
      description: `Set the paid hours of a day, site and labor class (one row each). A row that is there already needs its version. ${LISTS} ${CLOSED}`,
      inputSchema: {
        entries: z
          .array(
            z.object({
              date: dayArg,
              labor_class: namedArg('Labor class').optional(),
              site: namedArg('Site').optional(),
              hours: hoursArg,
              paid: moneyArg.nullable().optional().describe('Real gross pay for the day, in dollars.'),
              version: z
                .number()
                .int()
                .positive()
                .optional()
                .describe('Of the row that is there (pulse_list_entries).'),
            }),
          )
          .min(1)
          .max(MAX_ENTRIES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_paid_hours', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        const entries = await inOrder(args.entries, async (entry) => ({
          workDate: entry.date,
          laborClassId: (await look.idOf('laborClass', entry.labor_class)) ?? undefined,
          siteId: (await look.idOf('site', entry.site)) ?? undefined,
          paidHours: numberText(entry.hours),
          paidCents: centsOrNull(entry.paid, 'pay'),
          version: entry.version,
        }));
        return summary(
          await save((dry) => api.write<readonly Row[]>('paid_hours.save_many', { entries }, dry)),
          dryRun,
        );
      }),
  );

  server.registerTool(
    'pulse_save_materials',
    {
      title: 'Save Pulse materials',
      description: `Log material used on jobs. An item that is not there yet is made from its SKU. ${LISTS} ${CLOSED}`,
      inputSchema: {
        entries: z
          .array(
            z.object({
              ...editArgs,
              job: jobArg,
              date: dayArg,
              sku: z.string().trim().min(1).max(80),
              item_name: z.string().max(200).optional(),
              used: amountArg,
              scrapped: amountArg.optional(),
              planned: amountArg.nullable().optional(),
              unit_cost: priceArg.optional().describe('Default: the cost of the item.'),
              uom: z.string().max(20).optional(),
              lot: z.string().max(80).nullable().optional(),
              supplied_by: z.enum(['us', 'client']).nullable().optional(),
              note: noteArg,
            }),
          )
          .min(1)
          .max(MAX_ENTRIES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_materials', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        const entries = await inOrder(args.entries, async (entry) => ({
          ...edit(entry),
          jobId: (await look.job(entry.job)).id,
          usageDate: entry.date,
          itemSku: entry.sku,
          itemName: entry.item_name,
          quantityUsed: numberText(entry.used),
          quantityScrapped: numberMaybe(entry.scrapped),
          quantityPlanned: numberOrNull(entry.planned),
          unitCost: entry.unit_cost === undefined ? undefined : priceOrNull(entry.unit_cost),
          uom: entry.uom,
          lot: entry.lot,
          suppliedBy: entry.supplied_by,
          note: entry.note,
        }));
        const saved = await save((dry) => api.write<readonly Row[]>('materials.save_many', { entries }, dry));
        return summary(saved, dryRun, sumOf(saved, 'costCents'));
      }),
  );

  server.registerTool(
    'pulse_save_costs',
    {
      title: 'Save Pulse costs',
      description: `Log costs: on a job, on a client, or on the company when neither is given. A change must say the job (or job, client and site, null for none). ${LISTS} ${CLOSED}`,
      inputSchema: {
        entries: z
          .array(
            z.object({
              ...editArgs,
              job: jobArg.nullable().optional(),
              client: namedArg('Client').nullable().optional(),
              site: namedArg('Site').nullable().optional(),
              date: dayArg,
              category: z.enum([
                'freight',
                'packaging',
                'equipment',
                'outside_service',
                'rework',
                'supplies',
                'storage',
                'rent',
                'utilities',
                'salaried_staff',
                'insurance',
                'other',
              ]),
              amount: moneyArg,
              vendor: z.string().max(200).nullable().optional(),
              reference: z.string().max(120).nullable().optional(),
              note: noteArg,
            }),
          )
          .min(1)
          .max(MAX_ENTRIES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_costs', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        for (const entry of args.entries) restate(entry, entry.job ? ['job'] : ['job', 'client', 'site']);
        const entries = await inOrder(args.entries, async (entry) => ({
          ...edit(entry),
          jobId: entry.job === null ? null : await look.jobId(entry.job),
          clientId: await look.idOf('client', entry.client),
          siteId: await look.idOf('site', entry.site),
          costDate: entry.date,
          category: entry.category,
          amountCents: centsNumber(entry.amount),
          vendor: entry.vendor,
          reference: entry.reference,
          note: entry.note,
        }));
        const saved = await save((dry) => api.write<readonly Row[]>('costs.save_many', { entries }, dry));
        return summary(saved, dryRun, sumOf(saved, 'amountCents'));
      }),
  );

  server.registerTool(
    'pulse_save_revenue',
    {
      title: 'Save Pulse revenue',
      description: `Log invoices, fees, adjustments and credits on a job or a client. An invoice is a record of what was billed; a credit lowers revenue. A change must say the job (null for none). Give an amount, or a quantity and a unit price. ${LISTS} ${CLOSED}`,
      inputSchema: {
        entries: z
          .array(
            z.object({
              ...editArgs,
              job: jobArg.nullable().optional(),
              client: namedArg('Client').nullable().optional(),
              date: dayArg,
              kind: z.enum(['invoice', 'fee', 'adjustment', 'credit']),
              amount: moneyArg.optional(),
              quantity: amountArg.optional(),
              unit_price: priceArg.optional(),
              description: z.string().max(500).nullable().optional(),
              invoice_number: z.string().max(80).nullable().optional(),
              approved: z.boolean().optional(),
              note: noteArg,
            }),
          )
          .min(1)
          .max(MAX_ENTRIES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_revenue', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        for (const entry of args.entries) restate(entry, ['job']);
        const entries = await inOrder(args.entries, async (entry) => ({
          ...edit(entry),
          jobId: entry.job === null ? null : await look.jobId(entry.job),
          clientId: await look.idOf('client', entry.client),
          revenueDate: entry.date,
          kind: entry.kind,
          amountCents: entry.amount === undefined ? undefined : centsNumber(entry.amount),
          quantity: numberMaybe(entry.quantity),
          unitPrice: optional(entry.unit_price, (price) => priceOrNull(price)),
          description: entry.description,
          invoiceNumber: entry.invoice_number,
          approved: entry.approved,
          note: entry.note,
        }));
        const saved = await save((dry) => api.write<readonly Row[]>('revenue.save_many', { entries }, dry));
        // An invoice is a record of what was billed: it is not more revenue.
        const billed = saved.filter((row) => row.kind === 'invoice');
        return {
          ...summary(saved, dryRun),
          revenue_total: sumOf(
            saved.filter((row) => row.kind !== 'invoice'),
            'amountCents',
          ),
          invoiced_total: sumOf(billed, 'amountCents'),
        };
      }),
  );

  server.registerTool(
    'pulse_save_services',
    {
      title: 'Save Pulse service work',
      description: `Log extra services done for a job or a client: how many, the price, and the labor. A change must say the job (null for none), the hours and the material cost. ${LISTS} ${CLOSED}`,
      inputSchema: {
        entries: z
          .array(
            z.object({
              ...editArgs,
              service: namedArg('Service'),
              job: jobArg.nullable().optional(),
              client: namedArg('Client').nullable().optional(),
              site: namedArg('Site').optional(),
              date: dayArg,
              quantity: amountArg,
              unit_price: priceArg.nullable().optional().describe('Default: the price of the service.'),
              amount: moneyArg.optional(),
              labor_class: namedArg('Labor class').nullable().optional(),
              people: amountArg.nullable().optional(),
              hours: amountArg.optional(),
              overtime_hours: amountArg.optional(),
              material_cost: moneyArg.optional(),
              note: noteArg,
            }),
          )
          .min(1)
          .max(MAX_ENTRIES),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_services', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        for (const entry of args.entries) restate(entry, ['job', 'hours', 'material_cost']);
        const entries = await inOrder(args.entries, async (entry) => ({
          ...edit(entry),
          vasServiceId: (await look.service(entry.service)).id,
          jobId: entry.job === null ? null : await look.jobId(entry.job),
          clientId: await look.idOf('client', entry.client),
          siteId: (await look.idOf('site', entry.site)) ?? undefined,
          workDate: entry.date,
          quantity: numberText(entry.quantity),
          unitPrice: priceOrNull(entry.unit_price),
          amountCents: entry.amount === undefined ? undefined : centsNumber(entry.amount),
          laborClassId: await look.idOf('laborClass', entry.labor_class),
          headcount: numberOrNull(entry.people),
          hours: numberMaybe(entry.hours),
          overtimeHours: numberMaybe(entry.overtime_hours),
          materialCents:
            entry.material_cost === undefined ? undefined : centsNumber(entry.material_cost, 'material cost'),
          note: entry.note,
        }));
        const saved = await save((dry) =>
          api.write<readonly Row[]>('service_entries.save_many', { entries }, dry),
        );
        return summary(saved, dryRun, sumOf(saved, 'amountCents'));
      }),
  );
}
