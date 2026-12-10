/**
 * Program tools: programs, variants, price cards, charges, schedules, builds and output. Every change
 * goes through the Projects agent endpoint as the token's owner, who needs access to a program's money
 * to change its prices. Closing a month, deleting and linking Pulse jobs stay in Projects.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ProgramOverview, ProjectsApi, VariantInfo } from './projects-api.js';
import { centsOf, optional, personOf, priceOf, qtyOf } from './projects-values.js';
import { assertSome, dayArg } from './tools-projects-write.js';
import { answer, CHANGE, dryRunArg, READ, Refusal, WRITE, type Runner } from './write-run.js';

const programArg = z.string().trim().min(2).max(6).describe('Program key, e.g. "GLOVE".');
const idArg = z.string().uuid();
const versionArg = z
  .number()
  .int()
  .min(0)
  .describe('The version you read it at (programs_get). A newer one is refused.');
const money = z.union([z.string(), z.number()]);
const MONEY = 'Dollars, e.g. "1250.50".';

const variantRow = z.object({
  name: z.string().trim().min(1).max(80),
  key: z.string().trim().min(1).max(16).describe('Short code, e.g. "XL-BR".'),
  sku: z.string().max(64).nullable().optional(),
  default_qty: money.optional(),
  unit_price: money.optional().describe('Dollars per unit, up to 4 decimals.'),
});

const priceLine = z.object({
  kind: z.enum(['per_unit', 'per_order', 'per_hour', 'flat_monthly', 'monthly_minimum']),
  variant: z.string().optional().describe('per_unit only: a variant key. Leave out for every variant.'),
  price: money.describe('Dollars: per unit, per order, per hour, or per month.'),
  prorate: z.boolean().optional(),
  charge_while_paused: z.boolean().optional(),
  label: z.string().max(80).optional(),
});

type PriceLine = z.infer<typeof priceLine>;

function lineInput(line: PriceLine, variantId?: (key: string) => string) {
  if (line.variant && line.kind !== 'per_unit') throw new Refusal('Only a per_unit line is for one variant.');
  return {
    kind: line.kind,
    ...(line.variant &&
      (variantId ? { variantId: variantId(line.variant) } : { variantKey: line.variant.toUpperCase() })),
    ...(line.kind === 'per_unit' && { unitPrice: priceOf(line.price) }),
    ...(line.kind === 'per_hour' && { rateCents: Number(centsOf(line.price, 'hourly rate')) }),
    ...(line.kind !== 'per_unit' && line.kind !== 'per_hour' && { amountCents: centsOf(line.price) }),
    prorate: line.prorate,
    chargeWhilePaused: line.charge_while_paused,
    label: line.label,
  };
}

function variantIdIn(variants: readonly VariantInfo[], key: string): string {
  const found = variants.find(
    (variant) => variant.id === key || variant.key.toLowerCase() === key.trim().toLowerCase(),
  );
  if (!found)
    throw new Refusal(
      `No variant "${key}". Variants: ${variants.map((variant) => variant.key).join(', ') || 'none yet'}.`,
    );
  return found.id;
}

const variantInput = (row: z.infer<typeof variantRow>) => ({
  name: row.name,
  key: row.key.toUpperCase(),
  sku: row.sku,
  defaultQty: optional(row.default_qty, qtyOf),
  unitPrice: optional(row.unit_price, priceOf),
});

export function registerProgramsWriteTools(server: McpServer, api: ProjectsApi, run: Runner): void {
  registerReads(server, api);
  registerPrograms(server, api, run);
  registerVariants(server, api, run);
  registerPrices(server, api, run);
  registerWork(server, api, run);
}

function registerReads(server: McpServer, api: ProjectsApi): void {
  server.registerTool(
    'programs_list',
    {
      title: 'List programs',
      description: 'Programs the API token can open, with status, health and month numbers.',
      inputSchema: { include_archived: z.boolean().optional() },
      annotations: READ,
    },
    ({ include_archived }) => answer(() => api.read('programs.list', { includeArchived: include_archived })),
  );

  server.registerTool(
    'programs_get',
    {
      title: 'Get program',
      description:
        'A program with its variants, attributes, price card versions, one time charges and schedules, with the ids and versions a change needs.',
      inputSchema: { program: programArg },
      annotations: READ,
    },
    ({ program }) => answer(() => api.program(program)),
  );

  server.registerTool(
    'programs_get_builds',
    {
      title: 'Get program builds',
      description:
        'The builds of a program between two days (default: two weeks around today), with their ids.',
      inputSchema: { program: programArg, from: dayArg.optional(), to: dayArg.optional() },
      annotations: READ,
    },
    ({ program, from, to }) => answer(() => api.read('programs.builds', { key: program, from, to })),
  );

  server.registerTool(
    'programs_get_output_sheet',
    {
      title: 'Get output sheet',
      description: 'What was planned and built on one day of a program. Read this before you log output.',
      inputSchema: { program: programArg, date: dayArg },
      annotations: READ,
    },
    ({ program, date }) => answer(() => api.read('programs.output_sheet', { key: program, date })),
  );
}

function registerPrograms(server: McpServer, api: ProjectsApi, run: Runner): void {
  server.registerTool(
    'programs_create',
    {
      title: 'Create program',
      description:
        'Create a program with its variants and price card. It starts active. Add schedules and builds with the other tools. Look for it with programs_list first.',
      inputSchema: {
        name: z.string().trim().min(1).max(120),
        key: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,5}$/),
        owner: z.string().min(1).describe('Email, or the full name.'),
        start_date: dayArg,
        end_date: dayArg.nullable().optional(),
        unit: z
          .object({ singular: z.string().min(1).max(24), plural: z.string().min(1).max(24) })
          .describe('e.g. kit, kits'),
        timezone: z.string().min(1).max(64).describe('e.g. America/Chicago'),
        description: z.string().max(10_000).optional().describe('Plain text.'),
        customer: z
          .object({ kind: z.enum(['core', 'crm_account']), id: z.string().min(1).max(64) })
          .optional(),
        crm_deal_id: z.string().max(64).optional(),
        monthly_target: money.optional().describe(MONEY),
        variants: z.array(variantRow).max(200),
        price_lines: z.array(priceLine).max(250).describe('Empty: set prices later.'),
        one_time_charges: z
          .array(z.object({ label: z.string().min(1).max(80), amount: money, charge_on: dayArg }))
          .max(20)
          .optional(),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('programs_create', args, async (save) => {
        const ownerId = personOf(await api.people(), args.owner);
        const input = {
          start: { mode: 'scratch' },
          basics: {
            name: args.name,
            key: args.key.toUpperCase(),
            description: args.description,
            customer: args.customer ?? null,
            ownerId,
            startDate: args.start_date,
            endDate: args.end_date ?? null,
            unit: args.unit,
            timezone: args.timezone,
            calendar: { useWorkspace: true, workingDays: null, extraDaysOff: [], extraWorkDays: [] },
            monthlyTargetCents:
              args.monthly_target === undefined ? undefined : centsOf(args.monthly_target, 'monthly target'),
          },
          variants: {
            mode: 'list',
            axes: [],
            patterns: { name: '', key: '', sku: null },
            rows: [],
            manual: args.variants.map((row) => ({
              name: row.name,
              key: row.key.toUpperCase(),
              sku: row.sku ?? null,
              defaultQty: optional(row.default_qty, qtyOf) ?? null,
              unitPrice: optional(row.unit_price, priceOf) ?? null,
            })),
          },
          priceCard: {
            // A variant price is a card line too, and "later" would drop it without a word.
            later:
              args.price_lines.length === 0 && args.variants.every((row) => row.unit_price === undefined),
            effectiveFrom: args.start_date,
            lines: args.price_lines.map((line) => lineInput(line)),
            rules: [],
            oneTime: (args.one_time_charges ?? []).map((charge) => ({
              label: charge.label,
              amountCents: centsOf(charge.amount),
              chargeOn: charge.charge_on,
            })),
          },
          schedule: {
            enabled: false,
            name: '',
            pattern: 'weekdays',
            days: [],
            intervalWeeks: 1,
            startsOn: args.start_date,
            endsOn: null,
            leadDays: 7,
            lines: [],
          },
          links: { crmDealId: args.crm_deal_id ?? null },
        };
        const made = await save((dry) =>
          api.write<{ key: string; generated: unknown }>('programs.create', input, dry),
        );
        return {
          program: made.key,
          variants: args.variants.length,
          price_lines: args.price_lines.length,
          prices_set_later: input.priceCard.later,
        };
      }),
  );

  server.registerTool(
    'programs_update',
    {
      title: 'Update program',
      description:
        'Change a program. Only what you give changes. A description can be added, not replaced. Who owns it cannot be changed here.',
      inputSchema: {
        program: programArg,
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(20_000).optional().describe('Plain text. Only when it has none.'),
        start_date: dayArg.nullable().optional(),
        end_date: dayArg.nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_update', args, async (save) => {
        const patch = {
          name: args.name,
          description: args.description,
          startDate: args.start_date,
          endDate: args.end_date,
        };
        assertSome(patch);
        const saved = await save((dry) =>
          api.write<ProgramOverview['program']>(
            'programs.update',
            { key: args.program.toUpperCase(), patch },
            dry,
          ),
        );
        return { program: saved.key, name: saved.name };
      }),
  );

  server.registerTool(
    'programs_update_settings',
    {
      title: 'Update program settings',
      description:
        'Change program settings: unit names, work days, targets, reminders. Only what you give changes.',
      inputSchema: {
        program: programArg,
        expected_version: versionArg,
        unit_singular: z.string().max(24).optional(),
        unit_plural: z.string().max(24).optional(),
        working_days: z
          .array(z.number().int().min(0).max(6))
          .max(7)
          .nullable()
          .optional()
          .describe('0 is Sunday. Null: the workspace days.'),
        extra_days_off: z.array(dayArg).max(400).optional(),
        monthly_target: money.nullable().optional().describe(MONEY),
        daily_target_units: money.nullable().optional(),
        build_title_pattern: z.string().max(120).optional(),
        auto_start_on_output: z.boolean().optional(),
        auto_done_when_full: z.boolean().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_update_settings', args, async (save) => {
        const patch = {
          unitSingular: args.unit_singular,
          unitPlural: args.unit_plural,
          workingDays: args.working_days,
          extraDaysOff: args.extra_days_off,
          monthlyTargetCents: optional(args.monthly_target, (value) => centsOf(value, 'monthly target')),
          dailyTargetUnits: optional(args.daily_target_units, qtyOf),
          buildTitlePattern: args.build_title_pattern,
          autoStartOnOutput: args.auto_start_on_output,
          autoDoneWhenFull: args.auto_done_when_full,
        };
        assertSome(patch);
        const input = { key: args.program.toUpperCase(), expectedVersion: args.expected_version, patch };
        await save((dry) => api.write('programs.update_settings', input, dry));
        return {
          program: args.program.toUpperCase(),
          changed: Object.entries(patch).flatMap(([name, value]) => (value === undefined ? [] : [name])),
        };
      }),
  );
}

function registerVariants(server: McpServer, api: ProjectsApi, run: Runner): void {
  server.registerTool(
    'programs_add_variants',
    {
      title: 'Add program variants',
      description: 'Add 1 to 200 variants to a program, all or none.',
      inputSchema: { program: programArg, variants: z.array(variantRow).min(1).max(200), dry_run: dryRunArg },
      annotations: WRITE,
    },
    (args) =>
      run('programs_add_variants', args, async (save, dryRun) => {
        const input = { key: args.program.toUpperCase(), rows: args.variants.map(variantInput) };
        const all = await save((dry) => api.write<VariantInfo[]>('variants.create', input, dry));
        const keys = new Set(input.rows.map((row) => row.key));
        const added = all.filter((variant) => keys.has(variant.key));
        return {
          program: input.key,
          added: added.map((variant) => ({
            key: variant.key,
            name: variant.name,
            ...(!dryRun && { variant_id: variant.id }),
          })),
        };
      }),
  );

  server.registerTool(
    'programs_update_variant',
    {
      title: 'Update program variant',
      description: 'Change a variant: name, key, SKU or default quantity. Prices have their own tools.',
      inputSchema: {
        variant_id: idArg,
        expected_version: versionArg,
        name: z.string().trim().min(1).max(80).optional(),
        key: z.string().trim().min(1).max(16).optional(),
        sku: z.string().max(64).nullable().optional(),
        default_qty: money.nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_update_variant', args, async (save) => {
        const patch = {
          name: args.name,
          key: args.key?.toUpperCase(),
          sku: args.sku,
          defaultQty: optional(args.default_qty, qtyOf),
        };
        assertSome(patch);
        const saved = await save((dry) =>
          api.write<VariantInfo>(
            'variants.update',
            { id: args.variant_id, expectedVersion: args.expected_version, patch },
            dry,
          ),
        );
        return { variant_id: args.variant_id, key: saved.key, name: saved.name, sku: saved.sku };
      }),
  );

  server.registerTool(
    'programs_retire_variant',
    {
      title: 'Retire program variant',
      description: 'Retire a variant, or bring it back. Nothing is deleted.',
      inputSchema: {
        variant_id: idArg,
        action: z.enum(['retire', 'restore']).default('retire'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_retire_variant', args, async (save) => {
        await save((dry) =>
          api.write(
            args.action === 'retire' ? 'variants.retire' : 'variants.restore',
            { id: args.variant_id },
            dry,
          ),
        );
        return { variant_id: args.variant_id, action: args.action };
      }),
  );
}

function registerPrices(server: McpServer, api: ProjectsApi, run: Runner): void {
  server.registerTool(
    'programs_set_variant_price',
    {
      title: 'Set variant price',
      description: 'Set the unit price of one variant from a day on. This changes what is billed.',
      inputSchema: {
        variant_id: idArg,
        price: money.nullable().describe('Dollars, up to 4 decimals. Null: the price card decides.'),
        starts_on: dayArg.optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_set_variant_price', args, async (save) => {
        const unitPrice = args.price === null ? null : priceOf(args.price);
        await save((dry) =>
          api.write(
            'variants.set_rate',
            { variantId: args.variant_id, unitPrice, startsOn: args.starts_on },
            dry,
          ),
        );
        return { variant_id: args.variant_id, price: unitPrice, starts_on: args.starts_on ?? null };
      }),
  );

  server.registerTool(
    'programs_draft_price_card',
    {
      title: 'Draft price card',
      description: 'Start a draft price card version. Nothing is billed from it until it is published.',
      inputSchema: {
        program: programArg,
        from: z
          .union([z.enum(['current', 'empty']), idArg])
          .default('current')
          .describe('Copy the current card, start empty, or copy a version by id.'),
        effective_from: dayArg,
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('programs_draft_price_card', args, async (save, dryRun) => {
        const input = {
          key: args.program.toUpperCase(),
          from: args.from,
          effectiveFrom: args.effective_from,
        };
        const draft = await save((dry) =>
          api.write<{ id: string; version: number; lines: unknown[] }>('price_card.create_draft', input, dry),
        );
        return {
          program: input.key,
          effective_from: args.effective_from,
          lines: draft.lines,
          ...(!dryRun && { version_id: draft.id, version: draft.version }),
        };
      }),
  );

  server.registerTool(
    'programs_edit_price_card',
    {
      title: 'Edit draft price card',
      description: 'Change a draft price card version. lines, when given, replace all its lines.',
      inputSchema: {
        program: programArg,
        version_id: idArg,
        expected_version: versionArg,
        effective_from: dayArg.optional(),
        label: z.string().max(80).nullable().optional(),
        note: z.string().max(2_000).nullable().optional(),
        lines: z.array(priceLine).max(250).optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_edit_price_card', args, async (save) => {
        const variants = args.lines?.some((line) => line.variant)
          ? (await api.program(args.program)).variants
          : [];
        const change = {
          effectiveFrom: args.effective_from,
          label: args.label,
          note: args.note,
          lines: args.lines?.map((line) => lineInput(line, (key) => variantIdIn(variants, key))),
        };
        assertSome(change);
        const input = { versionId: args.version_id, expectedVersion: args.expected_version, ...change };
        const saved = await save((dry) =>
          api.write<{ version: number; lines: unknown[]; summary: string | null }>(
            'price_card.update_draft',
            input,
            dry,
          ),
        );
        return {
          version_id: args.version_id,
          version: saved.version,
          summary: saved.summary,
          lines: saved.lines,
        };
      }),
  );

  server.registerTool(
    'programs_publish_price_card',
    {
      title: 'Publish price card',
      description:
        'Publish a draft price card version. From its start day it decides what is billed, and open days are priced again.',
      inputSchema: { version_id: idArg, expected_version: versionArg, dry_run: dryRunArg },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_publish_price_card', args, async (save) => {
        const result = await save((dry) =>
          api.write<{ repricedRows: number; number: number }>(
            'price_card.publish',
            { versionId: args.version_id, expectedVersion: args.expected_version },
            dry,
          ),
        );
        return { version_id: args.version_id, number: result.number, repriced_rows: result.repricedRows };
      }),
  );

  server.registerTool(
    'programs_add_charge',
    {
      title: 'Add one time charge',
      description: 'Add a one time charge or adjustment to a program. This changes what is billed.',
      inputSchema: {
        program: programArg,
        kind: z.enum(['setup', 'adjustment']),
        label: z.string().trim().min(1).max(120),
        amount: money.describe(`${MONEY} Negative for a credit.`),
        charge_on: dayArg,
        reason: z.string().max(2_000).optional(),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('programs_add_charge', args, async (save, dryRun) => {
        const amountCents = centsOf(args.amount);
        const input = {
          key: args.program.toUpperCase(),
          kind: args.kind,
          chargeOn: args.charge_on,
          amountCents,
          label: args.label,
          reason: args.reason,
        };
        const made = await save((dry) => api.write<{ id: string }>('charges.add', input, dry));
        return {
          program: input.key,
          label: args.label,
          amount_cents: amountCents,
          charge_on: args.charge_on,
          ...(!dryRun && { charge_id: made.id }),
        };
      }),
  );
}

function registerWork(server: McpServer, api: ProjectsApi, run: Runner): void {
  server.registerTool(
    'programs_add_schedule',
    {
      title: 'Add program schedule',
      description: 'Add a schedule that plans builds ahead.',
      inputSchema: {
        program: programArg,
        name: z.string().trim().min(1).max(80),
        pattern: z.enum(['daily', 'weekdays', 'custom_days', 'every_n_weeks']),
        days: z.array(z.number().int().min(0).max(6)).max(7).optional().describe('0 is Sunday.'),
        interval_weeks: z.number().int().min(1).max(12).optional(),
        starts_on: dayArg,
        ends_on: dayArg.nullable().optional(),
        lead_days: z.number().int().min(0).max(60).optional(),
        lines: z
          .array(z.object({ variant: z.string().describe('Variant key.'), qty: money }))
          .min(1)
          .max(200),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('programs_add_schedule', args, async (save, dryRun) => {
        const { variants } = await api.program(args.program);
        const input = {
          name: args.name,
          pattern: args.pattern,
          days: args.days,
          intervalWeeks: args.interval_weeks,
          startsOn: args.starts_on,
          endsOn: args.ends_on,
          leadDays: args.lead_days,
          lines: args.lines.map((line) => ({
            variantId: variantIdIn(variants, line.variant),
            qty: qtyOf(line.qty),
          })),
        };
        const made = await save((dry) =>
          api.write<{ id: string }>('schedules.create', { key: args.program.toUpperCase(), input }, dry),
        );
        return {
          program: args.program.toUpperCase(),
          schedule: args.name,
          ...(!dryRun && { schedule_id: made.id }),
        };
      }),
  );

  server.registerTool(
    'programs_change_schedule',
    {
      title: 'Pause, resume or end schedule',
      description: 'Pause, resume or end a schedule. Nothing is deleted.',
      inputSchema: {
        schedule_id: idArg,
        action: z.enum(['pause', 'resume', 'end']),
        ends_on: dayArg.optional().describe('end only, and required for it.'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_change_schedule', args, async (save) => {
        if ((args.action === 'end') !== (args.ends_on !== undefined))
          throw new Refusal('Give ends_on to end a schedule, and only for that.');
        await save((dry) =>
          api.write(`schedules.${args.action}`, { id: args.schedule_id, endsOn: args.ends_on }, dry),
        );
        return { schedule_id: args.schedule_id, action: args.action };
      }),
  );

  server.registerTool(
    'programs_plan_builds',
    {
      title: 'Plan builds',
      description: 'Plan 1 to 200 builds, all or none.',
      inputSchema: {
        program: programArg,
        builds: z
          .array(
            z.object({
              variant: z.string().nullable().describe('Variant key, or null.'),
              date: dayArg,
              qty: money,
              assignee: z.string().optional(),
              title: z.string().max(500).optional(),
            }),
          )
          .min(1)
          .max(200),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('programs_plan_builds', args, async (save) => {
        const { variants } = await api.program(args.program);
        const people = args.builds.some((build) => build.assignee) ? await api.people() : [];
        const rows = args.builds.map((build) => ({
          variantId: build.variant === null ? null : variantIdIn(variants, build.variant),
          buildDate: build.date,
          plannedQty: qtyOf(build.qty),
          assigneeId: optional(build.assignee, (person) => personOf(people, person)),
          title: build.title,
        }));
        await save((dry) => api.write('builds.create_many', { key: args.program.toUpperCase(), rows }, dry));
        return { program: args.program.toUpperCase(), planned: rows.length };
      }),
  );

  server.registerTool(
    'programs_update_build',
    {
      title: 'Update build',
      description: 'Change a planned build: day, quantity or title.',
      inputSchema: {
        build_id: idArg,
        date: dayArg.optional(),
        qty: money.optional(),
        title: z.string().trim().min(1).max(500).optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_update_build', args, async (save) => {
        const patch = {
          buildDate: args.date,
          plannedQty: args.qty === undefined ? undefined : qtyOf(args.qty),
          title: args.title,
        };
        assertSome(patch);
        await save((dry) => api.write('builds.update', { taskId: args.build_id, patch }, dry));
        return {
          build_id: args.build_id,
          changed: Object.entries(patch).flatMap(([name, value]) => (value === undefined ? [] : [name])),
        };
      }),
  );

  server.registerTool(
    'programs_cancel_builds',
    {
      title: 'Cancel builds',
      description: 'Cancel builds, or bring cancelled ones back. Nothing is deleted.',
      inputSchema: {
        build_ids: z.array(idArg).min(1).max(200),
        action: z.enum(['cancel', 'restore']).default('cancel'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_cancel_builds', args, async (save) => {
        const result = await save((dry) =>
          api.write<{ changed: number }>(`builds.${args.action}`, { ids: args.build_ids }, dry),
        );
        return { action: args.action, changed: result.changed };
      }),
  );

  server.registerTool(
    'programs_log_output',
    {
      title: 'Log program output',
      description:
        'Log what was built on a day. This changes what is billed. Read programs_get_output_sheet first.',
      inputSchema: {
        program: programArg,
        date: dayArg,
        entries: z
          .array(
            z.object({
              build_id: idArg,
              mode: z.enum(['add', 'set']).describe('add to what is logged, or set the day total.'),
              qty: money,
              scrap_qty: money.optional(),
              note: z.string().max(500).optional(),
              mark_done: z.boolean().optional(),
              expected_version: z
                .number()
                .int()
                .min(1)
                .nullable()
                .optional()
                .describe(
                  'For set: the outputVersion programs_get_output_sheet shows for this build (null when it has none). Leave out to use the version on the sheet now.',
                ),
            }),
          )
          .min(1)
          .max(200),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('programs_log_output', args, async (save) => {
        // Setting a day total replaces the row the sheet showed, so the server needs that row's version.
        const needsVersion = args.entries.some(
          (entry) => entry.mode === 'set' && entry.expected_version === undefined,
        );
        const onSheet = needsVersion
          ? await outputVersions(api, args.program.toUpperCase(), args.date)
          : new Map<string, number | null>();
        const entries = args.entries.map((entry) => ({
          buildId: entry.build_id,
          mode: entry.mode,
          qty: qtyOf(entry.qty),
          scrapQty: entry.scrap_qty === undefined ? undefined : qtyOf(entry.scrap_qty),
          note: entry.note,
          markDone: entry.mark_done,
          ...(entry.mode === 'set' && {
            expectedVersion:
              entry.expected_version !== undefined
                ? entry.expected_version
                : (onSheet.get(entry.build_id) ?? null),
          }),
        }));
        await save((dry) =>
          api.write('output.log', { key: args.program.toUpperCase(), date: args.date, entries }, dry),
        );
        return { program: args.program.toUpperCase(), date: args.date, entries: entries.length };
      }),
  );
}

/** Each build's output row version for the day, as the output sheet shows it (null: no output yet). */
async function outputVersions(
  api: ProjectsApi,
  key: string,
  date: string,
): Promise<Map<string, number | null>> {
  const sheet = await api.read<{ rows: readonly { buildId: string; outputVersion: number | null }[] }>(
    'programs.output_sheet',
    { key, date },
  );
  return new Map(sheet.rows.map((row) => [row.buildId, row.outputVersion]));
}
