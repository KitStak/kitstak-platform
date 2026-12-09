/** Pulse job tools: jobs, their dated prices, quote and budget, status and notes. */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { JobInfo, PlanInfo, PulseApi } from './pulse-api.js';
import { optional } from './projects-values.js';
import { assertSome } from './tools-projects-write.js';
import { shownJob } from './tools-pulse-read.js';
import {
  amountArg,
  basisPointsOf,
  centsNumber,
  centsOrNull,
  dayArg,
  dollars,
  jobArg,
  moneyArg,
  namedArg,
  numberMaybe,
  numberOrNull,
  priceArg,
  priceOrNull,
  PulseLookup,
} from './pulse-values.js';
import { CHANGE, dryRunArg, Refusal, WRITE, type Runner } from './write-run.js';

const planArg = z
  .object({
    units: amountArg.optional(),
    revenue: moneyArg.optional(),
    labor_hours: amountArg.optional(),
    labor_cost: moneyArg.optional(),
    setup_hours: amountArg.optional(),
    setup_cost: moneyArg.optional(),
    material_cost: moneyArg.optional(),
    other_cost: moneyArg.optional(),
    note: z.string().max(2000).optional(),
  })
  .describe('Totals of the plan. Money in dollars.');
type PlanArgs = z.infer<typeof planArg>;

const money = (value: string | number | undefined, what: string) =>
  value === undefined ? undefined : centsNumber(value, what);

const planInput = (plan: PlanArgs) => ({
  units: numberMaybe(plan.units),
  revenueCents: money(plan.revenue, 'revenue'),
  laborHours: numberMaybe(plan.labor_hours),
  laborCents: money(plan.labor_cost, 'labor cost'),
  setupHours: numberMaybe(plan.setup_hours),
  setupCents: money(plan.setup_cost, 'setup cost'),
  materialCents: money(plan.material_cost, 'material cost'),
  otherCents: money(plan.other_cost, 'other cost'),
  note: plan.note,
});

const jobFields = {
  job_type: namedArg('Job type').optional(),
  site: namedArg('Site').optional(),
  kind: z.enum(['one_time', 'ongoing']).optional(),
  pricing: z.enum(['per_unit', 'fixed', 'hourly']).optional(),
  unit: z.string().trim().max(30).optional().describe('What one unit is called.'),
  planned_units: amountArg.optional(),
  fixed_price: moneyArg.nullable().optional(),
  material_method: z.enum(['standard', 'actual']).optional(),
  parts_owner: z.enum(['us', 'client']).nullable().optional(),
  labor_class: namedArg('Labor class').nullable().optional(),
  pace: amountArg.nullable().optional().describe('Units one person should finish in an hour.'),
  target_margin: amountArg.nullable().optional().describe('Percent, like 12.5.'),
  start_date: dayArg.nullable().optional(),
  due_date: dayArg.nullable().optional(),
  po_number: z.string().max(80).nullable().optional(),
  description: z.string().max(5000).nullable().optional(),
  kit_sku: z.string().max(80).nullable().optional(),
  kit_name: z.string().max(200).nullable().optional(),
  pinned_note: z.string().max(1000).nullable().optional(),
};
type JobFields = z.infer<z.ZodObject<typeof jobFields>>;

export function registerPulseJobTools(server: McpServer, api: PulseApi, run: Runner): void {
  const fieldsOf = async (look: PulseLookup, args: JobFields) => ({
    jobTypeId: (await look.idOf('jobType', args.job_type)) ?? undefined,
    siteId: (await look.idOf('site', args.site)) ?? undefined,
    kind: args.kind,
    pricingModel: args.pricing,
    unitLabel: args.unit,
    plannedUnits: numberMaybe(args.planned_units),
    fixedPriceCents: centsOrNull(args.fixed_price, 'fixed price'),
    materialMethod: args.material_method,
    partsOwner: args.parts_owner,
    defaultLaborClassId: await look.idOf('laborClass', args.labor_class),
    standardUph: numberOrNull(args.pace),
    targetMarginBp: optional(args.target_margin, basisPointsOf),
    startDate: args.start_date,
    dueDate: args.due_date,
    poNumber: args.po_number,
    description: args.description,
    kitSku: args.kit_sku,
    kitName: args.kit_name,
    pinnedNote: args.pinned_note,
  });

  server.registerTool(
    'pulse_create_job',
    {
      title: 'Create a Pulse job',
      description:
        'Create a job in Pulse. The client must be there already (pulse_save_client). Look for the job with pulse_list_jobs first.',
      inputSchema: {
        name: z.string().trim().min(1).max(200),
        client: namedArg('Client'),
        number: z
          .string()
          .trim()
          .regex(/^[^\s,;]{1,40}$/, 'No spaces or commas.')
          .optional()
          .describe('Default: the next number.'),
        status: z.enum(['planned', 'active', 'on_hold', 'completed', 'cancelled']).optional(),
        completed_date: dayArg.optional(),
        unit_price: priceArg.optional(),
        bill_rate: moneyArg.optional().describe('Dollars an hour, for hourly pricing.'),
        material_cost_per_unit: priceArg.optional(),
        quote: planArg.optional(),
        budget: planArg.optional(),
        ...jobFields,
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('pulse_create_job', args, async (save, dryRun) => {
        const look = new PulseLookup(api);
        const input = {
          name: args.name,
          clientId: (await look.client(args.client)).id,
          number: args.number,
          status: args.status,
          completedDate: args.completed_date,
          unitPrice: args.unit_price === undefined ? undefined : priceOrNull(args.unit_price),
          billRateCents: money(args.bill_rate, 'bill rate'),
          materialCostPerUnit:
            args.material_cost_per_unit === undefined ? undefined : priceOrNull(args.material_cost_per_unit),
          ...(await fieldsOf(look, args)),
          quote: args.quote && planInput(args.quote),
          budget: args.budget && planInput(args.budget),
        };
        const made = await save((dry) => api.write<JobInfo>('jobs.create', input, dry));
        const { job, ...rest } = shownJob(made);
        // A number Pulse picked in a dry run is not kept.
        return dryRun && args.number === undefined ? rest : { job, ...rest };
      }),
  );

  server.registerTool(
    'pulse_update_job',
    {
      title: 'Update a Pulse job',
      description:
        'Change a job. Only what you give changes. Prices go through pulse_set_job_price and status through pulse_set_job_status. Changing planned units, pricing or who owns the parts works out the job again in open months.',
      inputSchema: {
        job: jobArg,
        name: z.string().trim().min(1).max(200).optional(),
        number: z
          .string()
          .trim()
          .regex(/^[^\s,;]{1,40}$/, 'No spaces or commas.')
          .optional(),
        client: namedArg('Client').optional(),
        ...jobFields,
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_update_job', args, async (save) => {
        const look = new PulseLookup(api);
        const before = await look.job(args.job);
        const patch = {
          name: args.name,
          number: args.number,
          clientId: (await look.idOf('client', args.client)) ?? undefined,
          ...(await fieldsOf(look, args)),
        };
        assertSome(patch);
        const after = await save((dry) =>
          api.write<JobInfo>('jobs.update', { jobId: before.id, patch, version: before.version }, dry),
        );
        return { before: shownJob(before), after: shownJob(after) };
      }),
  );

  server.registerTool(
    'pulse_set_job_status',
    {
      title: 'Set a Pulse job status',
      description:
        'Move a job to another status. Completing a fixed price job books its true up on the completed date.',
      inputSchema: {
        job: jobArg,
        status: z.enum(['planned', 'active', 'on_hold', 'completed', 'cancelled']),
        completed_date: dayArg.optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_set_job_status', args, async (save) => {
        const before = await api.job(args.job);
        const after = await save((dry) =>
          api.write<JobInfo>(
            'jobs.set_status',
            {
              jobId: before.id,
              status: args.status,
              completedDate: args.completed_date,
              version: before.version,
            },
            dry,
          ),
        );
        return {
          job: before.number,
          before: before.status,
          after: after.status,
          completed_date: after.completedDate,
        };
      }),
  );

  server.registerTool(
    'pulse_set_job_price',
    {
      title: 'Set a Pulse job price',
      description:
        'Set the price of a job from a day on. Work already logged from that day, in open months, gets the new price. Not for a job a program prices.',
      inputSchema: {
        job: jobArg,
        from: dayArg.optional().describe('First day of the price. Default: today at the site.'),
        unit_price: priceArg.nullable().optional(),
        bill_rate: moneyArg.nullable().optional(),
        material_cost_per_unit: priceArg.optional(),
        note: z.string().max(500).optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_set_job_price', args, async (save) => {
        const job = await api.job(args.job);
        const price = {
          unitPrice: priceOrNull(args.unit_price),
          billRateCents: centsOrNull(args.bill_rate, 'bill rate'),
          materialCostPerUnit:
            args.material_cost_per_unit === undefined ? undefined : priceOrNull(args.material_cost_per_unit),
        };
        assertSome(price);
        const done = await save((dry) =>
          api.write<{ effectiveFrom: string; moved: boolean; job: JobInfo }>(
            'jobs.set_price',
            { jobId: job.id, effectiveFrom: args.from, ...price, note: args.note },
            dry,
          ),
        );
        const set = done.job.prices?.find((row) => row.effectiveFrom === done.effectiveFrom);
        return {
          job: job.number,
          from: done.effectiveFrom,
          moved_to_first_open_day: done.moved,
          unit_price: set?.unitPrice ?? null,
          bill_rate: dollars(set?.billRateCents),
          material_cost_per_unit: set?.materialCostPerUnit ?? null,
        };
      }),
  );

  server.registerTool(
    'pulse_save_job_plan',
    {
      title: 'Save a Pulse quote or budget',
      description:
        'Save the totals of a job quote or budget. Only what you give changes. A plan that is made of lines is changed in Pulse. A note can be added, not replaced.',
      inputSchema: { job: jobArg, plan: z.enum(['quote', 'budget']), totals: planArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_save_job_plan', args, async (save) => {
        const job = await api.job(args.job);
        const before = job[args.plan] ?? null;
        const totals = planInput(args.totals);
        assertSome(totals);
        const after = await save((dry) =>
          api.write<PlanInfo>(
            'jobs.save_plan',
            { jobId: job.id, plan: args.plan, input: { ...totals, version: before?.version } },
            dry,
          ),
        );
        const shown = (plan: PlanInfo) => ({
          units: plan.units,
          revenue: dollars(plan.revenueCents),
          labor_hours: plan.laborHours,
          labor_cost: dollars(plan.laborCents),
          setup_hours: plan.setupHours,
          setup_cost: dollars(plan.setupCents),
          material_cost: dollars(plan.materialCents),
          other_cost: dollars(plan.otherCents),
        });
        return { job: job.number, plan: args.plan, before: before && shown(before), after: shown(after) };
      }),
  );

  server.registerTool(
    'pulse_archive_job',
    {
      title: 'Archive a Pulse job',
      description:
        'Archive a job, or bring it back. Nothing is deleted. An active job must be finished, held or cancelled first.',
      inputSchema: {
        job: jobArg,
        action: z.enum(['archive', 'restore']).default('archive'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('pulse_archive_job', args, async (save) => {
        const job = await api.job(args.job);
        await save((dry) =>
          api.write('jobs.archive', { jobId: job.id, archived: args.action === 'archive' }, dry),
        );
        return { job: job.number, name: job.name, action: args.action };
      }),
  );

  server.registerTool(
    'pulse_add_note',
    {
      title: 'Add a Pulse note',
      description: 'Add a note to the activity of a job or a client.',
      inputSchema: {
        job: jobArg.optional(),
        client: namedArg('Client').optional(),
        text: z.string().trim().min(1).max(4000),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('pulse_add_note', args, async (save) => {
        if ((args.job === undefined) === (args.client === undefined))
          throw new Refusal('Give a job or a client, one of them.');
        const look = new PulseLookup(api);
        const target = {
          jobId: await look.jobId(args.job),
          clientId: (await look.idOf('client', args.client)) ?? undefined,
        };
        await save((dry) => api.write('notes.add', { ...target, body: args.text }, dry));
        return { on: args.job ?? args.client };
      }),
  );
}
