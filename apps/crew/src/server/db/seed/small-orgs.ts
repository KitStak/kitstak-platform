/**
 * The `northwind-robotics` and `crew-only` Crew stories (docs/crew/SPEC.md section 10), written through
 * the domain layer from the data in `small-org-plans.ts`:
 *   1. setup: the site with its rules (California or Federal), areas, labor classes, the agency, roles;
 *   2. people: written one by one (northwind) or brought in through the people importer as a file (crew-only);
 *   3. schedule: the template, last week and this week published, next week a draft (with open slots);
 *   4. the clock story, approvals, time off, cards and the plan (`small-org-story.ts`).
 * Neither org reads WMS, Projects or Pulse: the plan is typed by hand, which is the point of crew-only.
 * Idempotent: every row is found by its natural key, and the importer runs only while the org has nobody.
 */
import 'server-only';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { member, user } from '@kitstak/db/schema';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { laborClasses, memberRoles, people, shifts, siteRules, sites } from '@/server/db/schema';
import { inTx, todayInZone, type DomainContext } from '@/server/domain/_shared';
import { addImportRows, checkImport, commitImport, createImportBatch } from '@/server/domain/imports';
import { saveLaborRules } from '@/server/domain/labor-rules';
import { writePerson } from '@/server/domain/people';
import { hashPin } from '@/server/domain/pins';
import {
  addShiftsFromTemplates,
  assignPeopleToTemplate,
  getScheduleWeek,
  updateShift,
} from '@/server/domain/schedule';
import { createTemplate, listTemplates } from '@/server/domain/templates';
import { upsertVendorKind } from '@/server/domain/vendors';
import { mapHeaders } from '@/lib/csv/headers';
import { parseCsv } from '@/lib/csv/parse';
import { PEOPLE_COLUMNS } from '@/lib/csv/people';
import { toCsv } from '@/lib/csv/write';
import { addDays } from '@/lib/dates';
import { PRESET_RULES } from '@/lib/time/presets';
import { weekStartOf } from '@/lib/time/zone';
import { RULES_FROM, seedPhase0 } from './phase0';
import { SEED_PIN } from './phase1';
import type { SmallOrgPlan, SmallPerson } from './small-org-plans';
import { seedSmallStory, type SmallStorySummary } from './small-org-story';

export interface SmallOrgSummary extends SmallStorySummary {
  readonly people: number;
  readonly imported: number;
  readonly roles: number;
  readonly shiftsAdded: number;
  readonly openSlots: number;
}

type SiteRow = typeof sites.$inferSelect;

const seedEmail = (row: SmallPerson, slug: string) =>
  `${row.firstName}.${row.lastName}.${row.number}`.toLowerCase().replace(/[^a-z0-9.]/g, '') +
  `@${slug}.crew-seed.example`;

async function setupRows(
  ctx: DomainContext,
  plan: SmallOrgPlan,
): Promise<{ site: SiteRow; classBy: Map<string, string>; agencyId: string | null; roles: number }> {
  await seedPhase0(ctx, {
    weekStart: 0,
    sites: [
      {
        code: plan.site.code,
        name: plan.site.name,
        timezone: plan.site.timezone,
        isDefault: true,
        areas: plan.areas,
      },
    ],
  });
  const [site] = await db
    .select()
    .from(sites)
    .where(
      and(eq(sites.orgId, ctx.orgId), sql`upper(${sites.code}) = ${plan.site.code}`, isNull(sites.deletedAt)),
    );
  if (!site) throw new Error(`Seed: site ${plan.site.code} was not made.`);
  // Phase 0 writes Federal rows; a California site gets its preset through the real rules path.
  // Only once: a later run must not rewrite rules under a week payroll already approved.
  const [inForce] = await db
    .select({ preset: siteRules.preset })
    .from(siteRules)
    .where(
      and(
        eq(siteRules.orgId, ctx.orgId),
        eq(siteRules.siteId, site.id),
        eq(siteRules.effectiveFrom, RULES_FROM),
      ),
    );
  if (plan.site.preset !== 'federal' && inForce?.preset !== plan.site.preset)
    await saveLaborRules(ctx, {
      siteId: site.id,
      effectiveFrom: RULES_FROM,
      rules: PRESET_RULES[plan.site.preset],
      note: 'California daily overtime and meal checks',
    });
  return inTx(async (tx) => {
    const classBy = new Map<string, string>();
    for (const row of plan.classes) {
      const [found] = await tx
        .select({ id: laborClasses.id })
        .from(laborClasses)
        .where(
          and(
            eq(laborClasses.orgId, ctx.orgId),
            sql`lower(${laborClasses.code}) = lower(${row.code})`,
            isNull(laborClasses.deletedAt),
          ),
        );
      const id = found
        ? found.id
        : (
            await tx
              .insert(laborClasses)
              .values({
                orgId: ctx.orgId,
                code: row.code,
                name: row.name,
                kind: row.kind,
                isDefault: row.isDefault,
                source: 'manual',
                wageCents: row.tempWage ? Math.round(Number(row.tempWage) * 100) : null,
              })
              .returning({ id: laborClasses.id })
          )[0]!.id;
      classBy.set(row.code, id);
    }
    const agencyId = plan.agency
      ? (
          await upsertVendorKind(tx, ctx, {
            name: plan.agency.name,
            kind: 'temp_agency',
            email: plan.agency.email,
            phone: plan.agency.phone,
          })
        ).vendor.id
      : null;
    const users = await tx
      .select({ id: user.id, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, ctx.orgId));
    const userBy = new Map(users.map((row) => [row.email.toLowerCase(), row.id]));
    let roles = 0;
    for (const entry of plan.roles) {
      const userId = userBy.get(entry.email);
      if (!userId) continue;
      const siteIds = entry.role === 'supervisor' ? [site.id] : null;
      await tx
        .insert(memberRoles)
        .values({ orgId: ctx.orgId, userId, role: entry.role, siteIds, updatedBy: ctx.userId })
        .onConflictDoUpdate({
          target: [memberRoles.orgId, memberRoles.userId],
          set: { role: entry.role, siteIds },
        });
      roles += 1;
    }
    return { site, classBy, agencyId, roles };
  });
}

/** Northwind: each person through `writePerson`, leads first, linked to their logins. */
async function writePeople(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
  classBy: Map<string, string>,
  agencyId: string | null,
): Promise<number> {
  return inTx(async (tx) => {
    const areaRows = await tx.execute<{ id: string; code: string }>(
      sql`select id, upper(code) as code from crew.areas where org_id = ${ctx.orgId} and site_id = ${site.id} and deleted_at is null`,
    );
    const areaBy = new Map(areaRows.rows.map((row) => [row.code, row.id]));
    const users = await tx
      .select({ id: user.id, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, ctx.orgId));
    const userBy = new Map(users.map((row) => [row.email.toLowerCase(), row.id]));
    const existing = await tx
      .select({ id: people.id, number: people.number })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), isNull(people.deletedAt)));
    const idOf = new Map(existing.map((row) => [row.number, row.id]));
    const today = todayInZone(site.timezone);
    let made = 0;
    const ordered = [
      ...plan.people.filter((row) => !row.leadNumber),
      ...plan.people.filter((row) => row.leadNumber),
    ];
    for (const row of ordered) {
      if (idOf.has(row.number)) continue;
      const result = await writePerson(
        tx,
        ctx,
        null,
        {
          number: row.number,
          firstName: row.firstName,
          lastName: row.lastName,
          kind: row.kind,
          status: 'active',
          homeSiteId: site.id,
          usualAreaId: areaBy.get(row.area) ?? null,
          laborClassId: classBy.get(row.classCode) ?? null,
          leadPersonId: row.leadNumber ? (idOf.get(row.leadNumber) ?? null) : null,
          agencyVendorId: row.kind === 'temp' ? agencyId : null,
          agencyRef: row.agencyRef,
          startDate: addDays(today, row.startOffsetDays),
          language: row.language,
          email: seedEmail(row, plan.slug),
          phone: `555-02${row.number.replace(/\D/g, '').slice(-2)}`,
          userId: row.userEmail ? (userBy.get(row.userEmail) ?? null) : null,
          notifyEmail: true,
        },
        {
          pay: row.wage
            ? { payType: 'hourly', overtimeExempt: false, wageCents: Math.round(Number(row.wage) * 100) }
            : undefined,
          options: { source: 'system', sourceRef: `seed:person:${row.number}` },
        },
      );
      idOf.set(row.number, result.id);
      made += 1;
    }
    return made;
  });
}

/** crew-only: the owner's spreadsheet, in the people template's columns, through the import center. */
export function crewOnlyPeopleCsv(plan: SmallOrgPlan, siteCode: string, today: string): string {
  const headers = [
    'employee_number',
    'first_name',
    'last_name',
    'kind',
    'site_code',
    'area_code',
    'labor_class',
    'start_date',
    'email',
    'phone',
    'language',
    'lead_employee_number',
    'pay_type',
    'wage_per_hour',
  ];
  const rows = plan.people.map((row) => [
    row.number,
    row.firstName,
    row.lastName,
    row.kind,
    siteCode,
    row.area,
    row.classCode,
    addDays(today, row.startOffsetDays),
    seedEmail(row, plan.slug),
    `555-03${row.number.slice(-2)}`,
    row.language,
    row.leadNumber ?? '',
    row.wage ? 'hourly' : '',
    row.wage ?? '',
  ]);
  return toCsv(headers, rows);
}

async function importPeople(ctx: DomainContext, plan: SmallOrgPlan, site: SiteRow): Promise<number> {
  const [has] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), isNull(people.deletedAt), eq(people.isSample, false)));
  if ((has?.n ?? 0) > 0) return 0;
  const csv = crewOnlyPeopleCsv(plan, site.code, todayInZone(site.timezone));
  const parsed = parseCsv(csv);
  const columns = mapHeaders(parsed.headers, PEOPLE_COLUMNS).columns;
  const { id } = await createImportBatch(ctx, {
    stream: 'people',
    fileName: 'harbor-lane-crew.csv',
    fileSize: csv.length,
    headers: parsed.headers,
    columns,
    options: { mode: 'all' },
  });
  await addImportRows(
    ctx,
    id,
    parsed.rows.map((cells, index) => ({ rowNumber: parsed.rowNumbers[index]!, cells })),
  );
  const check = await checkImport(ctx, id);
  if (check.error > 0)
    throw new Error(`Seed: the crew-only people file has ${check.error} rows with errors.`);
  const result = await commitImport(ctx, id);
  // The floor supervisor's person row is linked to her login, as the owner would in People.
  const linked = plan.people.filter((row) => row.userEmail);
  for (const row of linked) {
    const [login] = await db
      .select({ id: user.id })
      .from(user)
      .where(sql`lower(${user.email}) = ${row.userEmail}`);
    if (login)
      await db
        .update(people)
        .set({ userId: login.id })
        .where(and(eq(people.orgId, ctx.orgId), eq(people.number, row.number), isNull(people.userId)));
  }
  return result.written;
}

async function setPins(ctx: DomainContext): Promise<void> {
  if (process.env.NODE_ENV === 'production') return;
  const pinHash = await hashPin(SEED_PIN);
  await db
    .update(people)
    .set({ pinHash, pinSetAt: new Date() })
    .where(and(eq(people.orgId, ctx.orgId), isNull(people.pinHash), isNull(people.deletedAt)));
}

async function buildSchedule(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
): Promise<{ shiftsAdded: number; openSlots: number }> {
  const thisWeek = weekStartOf(todayInZone(site.timezone), site.weekStart);
  let shiftsAdded = 0;
  await inTx(async (tx) => {
    const have = new Map(
      (await listTemplates(ctx, { siteId: site.id }, tx)).map((row) => [row.code, row.id]),
    );
    if (!have.has(plan.template.code))
      have.set(
        plan.template.code,
        (
          await createTemplate(
            ctx,
            {
              siteId: site.id,
              ...plan.template,
              unpaidBreakMinutes: 30,
              defaultHeadcount: 1,
              isDefault: true,
            },
            {},
            tx,
          )
        ).id,
      );
    const templateId = have.get(plan.template.code)!;
    const crew = await tx
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.orgId, ctx.orgId),
          eq(people.homeSiteId, site.id),
          eq(people.status, 'active'),
          eq(people.isSample, false),
          isNull(people.deletedAt),
          isNull(people.userId),
        ),
      )
      .orderBy(people.number);
    for (const weekStart of [addDays(thisWeek, -7), thisWeek, addDays(thisWeek, 7)]) {
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(shifts)
        .where(
          and(
            eq(shifts.orgId, ctx.orgId),
            eq(shifts.siteId, site.id),
            eq(shifts.weekStart, weekStart),
            isNull(shifts.deletedAt),
          ),
        );
      if ((count?.n ?? 0) > 0) continue;
      shiftsAdded += (
        await addShiftsFromTemplates(ctx, { siteId: site.id, weekStart, templateIds: [templateId] }, {}, tx)
      ).added;
      await assignPeopleToTemplate(
        ctx,
        { siteId: site.id, weekStart, templateId, personIds: crew.map((row) => row.id) },
        {},
        tx,
      );
    }
  });
  return { shiftsAdded, openSlots: await openNextWeek(ctx, plan, site, thisWeek) };
}

async function openNextWeek(
  ctx: DomainContext,
  plan: SmallOrgPlan,
  site: SiteRow,
  thisWeek: string,
): Promise<number> {
  const next = addDays(thisWeek, 7);
  let week = await getScheduleWeek(ctx, { siteId: site.id, week: next });
  const open = () => week.days.reduce((sum, day) => sum + day.openSlots, 0);
  if (plan.openSlots > 0 && week.state.publishCount === 0 && open() === 0) {
    for (const shift of week.shifts.slice(0, plan.openSlots))
      await updateShift(ctx, shift.id, shift.version, { headcount: shift.headcount + 1 });
    week = await getScheduleWeek(ctx, { siteId: site.id, week: next });
  }
  return open();
}

export const seedSmallOrg = scoped(async function seedSmallOrg(
  ctx: DomainContext,
  plan: SmallOrgPlan,
): Promise<SmallOrgSummary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const { site, classBy, agencyId, roles } = await setupRows(ctx, plan);
  const written = plan.peopleBy === 'domain' ? await writePeople(ctx, plan, site, classBy, agencyId) : 0;
  const imported = plan.peopleBy === 'import' ? await importPeople(ctx, plan, site) : 0;
  await setPins(ctx);
  const schedule = await buildSchedule(ctx, plan, site);
  const story = await seedSmallStory(ctx, plan, site);
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), isNull(people.deletedAt), eq(people.isSample, false)));
  return { people: count?.n ?? 0, imported: imported + written, roles, ...schedule, ...story };
});
