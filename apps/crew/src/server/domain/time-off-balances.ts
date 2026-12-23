/**
 * Time off balances and types (docs/crew/SPEC.md 4.8). Balances are a ledger: payroll sets a balance
 * (Crew writes the difference), adjusts it by some hours, or imports a file of balances. No automatic
 * accrual in the first release. The import is checked first (every row, with what changes), then saved
 * as one batch that can be undone for 7 days. Types: code, name, paid, uses a balance, color.
 * Rights: `timeoff:balance` (payroll and up) for balances; `settings:manage` for types.
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { people, timeOffLedger, timeOffTypes } from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import { parseDate } from '@/lib/csv';
import { balanceText, hoursToMinutes, setDelta } from '@/lib/time-off';
import { logActivity } from './activity';
import { requireCrew } from './access';
import { balanceOne, ensureTimeOffTypes, ledgerDayTotals, type TimeOffTypeRecord } from './time-off-core';
import { assertVersion, cleanText, inTx, isUuid, todayInZone, type DomainContext } from './_shared';

const MAX_IMPORT_ROWS = 2000;
const UNDO_DAYS = 7;

export const setBalance = scoped(async function setBalance(
  ctx: DomainContext,
  input: {
    readonly personId: string;
    readonly typeId: string;
    readonly mode: 'set' | 'adjust';
    readonly hours: number;
    readonly note?: string | null;
  },
): Promise<{ readonly balance: number }> {
  await requireCrew(ctx, 'timeoff:balance');
  if (!isUuid(input.personId)) throw notFound('That person');
  const minutes = hoursToMinutes(input.hours);
  if (minutes === null || Math.abs(minutes) > 999_999)
    throw invalid('Type the hours as a number, like 40 or 7.5.', { hours: 'Type a number of hours.' });
  if (input.mode === 'adjust' && minutes === 0)
    throw invalid('An adjustment of 0 hours changes nothing.', {
      hours: 'Type hours to add, or a minus sign to take away.',
    });
  const note = cleanText(input.note)?.slice(0, 500) ?? null;
  return inTx(async (tx) => {
    const types = await ensureTimeOffTypes(tx, ctx.orgId);
    const type = types.find((entry) => entry.id === input.typeId);
    if (!type) throw invalid('Pick a kind of time off.');
    if (!type.usesBalance) throw invalid(`${type.name} does not use a balance.`);
    const [person] = await tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, ctx.orgId), eq(people.id, input.personId), isNull(people.deletedAt)));
    if (!person) throw notFound('That person');
    const current = await balanceOne(tx, ctx.orgId, person.id, type.id);
    const delta = input.mode === 'set' ? setDelta(current, minutes) : minutes;
    if (delta !== 0) {
      await tx.insert(timeOffLedger).values({
        orgId: ctx.orgId,
        personId: person.id,
        typeId: type.id,
        entryDate: todayInZone('UTC'),
        minutes: delta,
        reason: input.mode,
        note,
        createdBy: ctx.userId,
      });
    }
    await logActivity(tx, ctx, {
      verb: input.mode === 'set' ? 'timeoff.balance_set' : 'timeoff.balance_adjusted',
      entityType: 'person',
      entityId: person.id,
      before: { type: type.code, balance: balanceText(current) },
      after: { type: type.code, balance: balanceText(current + delta), note },
    });
    return { balance: current + delta };
  });
});

export interface ImportRowInput {
  readonly number: string;
  readonly type: string;
  readonly hours: string;
  /** `set` (default) makes the balance this many hours; `add` adds them. */
  readonly mode?: string | null;
  /**
   * The date the balance is true on (the file's `as_of` column), written as the ledger entry date.
   * Left out (not in the file at all): the whole batch's `asOf`, else today. Present but blank or not a
   * real date: the row has a problem.
   */
  readonly asOf?: string | null;
  readonly note?: string | null;
}

export interface ImportRowPlan {
  readonly line: number;
  readonly number: string;
  readonly name: string | null;
  readonly typeName: string | null;
  readonly mode: 'set' | 'add';
  /** The row's own as of date (`YYYY-MM-DD`), or null when the file has no as of column. */
  readonly asOf: string | null;
  /** The date the row is written on: its as of date, else the batch date, else today. Null on a row with a problem. */
  readonly onDate: string | null;
  /** The balance on `onDate` before this row: ledger entries dated on or before it, plus earlier rows of the file. */
  readonly asOfBefore: number | null;
  /** The balance on `onDate` after this row (what the file says, for a `set` row). */
  readonly asOfAfter: number | null;
  /** The balance now before the import: every ledger entry, time off used after the as of date included. */
  readonly nowBefore: number | null;
  /** The balance now once this row and the file's rows before it are saved. Hours used after the as of date stay used. */
  readonly nowAfter: number | null;
  readonly delta: number;
  readonly error: string | null;
  readonly personId: string | null;
  readonly typeId: string | null;
  readonly note: string | null;
}

export interface ImportCheck {
  readonly rows: readonly ImportRowPlan[];
  readonly ok: number;
  readonly unchanged: number;
  readonly errors: number;
}

/** Reads a row's as of cell: absent is fine (null), blank or not a date is a plain problem, after today too. */
function readAsOf(
  raw: string | null | undefined,
  latest: string,
): { readonly date: string | null; readonly error: string | null } {
  if (raw === undefined || raw === null) return { date: null, error: null };
  if (raw.trim() === '')
    return { date: null, error: 'No as of date. Write the date the balance is true on, like 2026-01-01.' };
  const parsed = parseDate(raw);
  if (!parsed.ok) return { date: null, error: `The as of date: ${parsed.message}` };
  if (parsed.value > latest)
    return {
      date: null,
      error: `The as of date ${parsed.value} is after today. Use the date the balance is true on.`,
    };
  return { date: parsed.value, error: null };
}

interface DatedMinutes {
  readonly date: string;
  readonly minutes: number;
}

/** The sum of the entries dated on or before `date`. */
const sumOnOrBefore = (entries: readonly DatedMinutes[], date: string): number =>
  entries.reduce((sum, entry) => (entry.date <= date ? sum + entry.minutes : sum), 0);
const sumAll = (entries: readonly DatedMinutes[]): number =>
  entries.reduce((sum, entry) => sum + entry.minutes, 0);

interface CheckedRow {
  readonly plan: ImportRowPlan;
  readonly ready: { readonly key: string; readonly date: string; readonly minutes: number } | null;
}

/**
 * A `set` row means "the balance was N hours on the as of date". Its delta is N minus the balance on that
 * date (ledger entries dated on or before it), so hours used after the as of date stay used. Good rows are
 * worked through in date order (then file order), each one building on the file's rows before it.
 */
async function planImport(
  executor: Executor,
  orgId: string,
  rows: readonly ImportRowInput[],
  defaultDate: string,
): Promise<ImportCheck> {
  if (rows.length === 0) throw invalid('The file has no rows.');
  if (rows.length > MAX_IMPORT_ROWS)
    throw invalid(`A balance file can have ${MAX_IMPORT_ROWS} rows at most.`);
  const types = await ensureTimeOffTypes(executor, orgId);
  const numbers = [...new Set(rows.map((row) => row.number.trim()).filter(Boolean))];
  const found =
    numbers.length > 0
      ? await executor
          .select({
            id: people.id,
            number: people.number,
            firstName: people.firstName,
            lastName: people.lastName,
            preferredName: people.preferredName,
          })
          .from(people)
          .where(
            and(
              eq(people.orgId, orgId),
              isNull(people.deletedAt),
              inArray(
                sql`lower(${people.number})`,
                numbers.map((n) => n.toLowerCase()),
              ),
            ),
          )
      : [];
  const byNumber = new Map(found.map((row) => [row.number.toLowerCase(), row]));
  const ledger = new Map<string, DatedMinutes[]>();
  for (const entry of await ledgerDayTotals(
    executor,
    orgId,
    found.map((row) => row.id),
  )) {
    const key = `${entry.personId}|${entry.typeId}`;
    ledger.set(key, [...(ledger.get(key) ?? []), { date: entry.entryDate, minutes: entry.minutes }]);
  }
  const typeOf = (text: string): TimeOffTypeRecord | undefined =>
    types.find(
      (type) =>
        type.code.toLowerCase() === text.trim().toLowerCase() ||
        type.name.toLowerCase() === text.trim().toLowerCase(),
    );
  // A day of slack so a file made in a time zone ahead of UTC is not refused for "today".
  const latest = addDays(todayInZone('UTC'), 1);
  const empty = {
    onDate: null,
    asOfBefore: null,
    asOfAfter: null,
    nowBefore: null,
    nowAfter: null,
    delta: 0,
  } as const;

  const checked: CheckedRow[] = rows.map((row, index) => {
    const line = index + 2;
    const asOf = readAsOf(row.asOf, latest);
    const number = row.number.trim();
    const person = byNumber.get(number.toLowerCase());
    const type = typeOf(row.type);
    const mode: 'set' | 'add' = (row.mode ?? '').trim().toLowerCase() === 'add' ? 'add' : 'set';
    const minutes = hoursToMinutes(row.hours);
    const base = {
      line,
      number,
      name: person ? `${person.preferredName?.trim() || person.firstName} ${person.lastName}` : null,
      typeName: type?.name ?? null,
      mode,
      asOf: asOf.date,
      personId: person?.id ?? null,
      typeId: type?.id ?? null,
      note: cleanText(row.note)?.slice(0, 500) ?? null,
    };
    const fail = (error: string): CheckedRow => ({ plan: { ...base, ...empty, error }, ready: null });
    if (!number) return fail('No employee number.');
    if (!person) return fail(`No person has the number ${number}.`);
    if (!type)
      return fail(
        `"${row.type}" is not a kind of time off. Use ${types.map((entry) => entry.code).join(', ')}.`,
      );
    if (!type.usesBalance) return fail(`${type.name} does not use a balance.`);
    if (minutes === null) return fail(`"${row.hours}" is not a number of hours.`);
    if (asOf.error) return fail(asOf.error);
    const date = asOf.date ?? defaultDate;
    return {
      plan: { ...base, ...empty, onDate: date, error: null },
      ready: { key: `${person.id}|${type.id}`, date, minutes },
    };
  });

  // Rows of the file already worked out, per person and kind: dated entries on top of the ledger.
  const planned = new Map<string, DatedMinutes[]>();
  const order = checked
    .map((entry, index) => ({ ready: entry.ready, index }))
    .filter(
      (entry): entry is { ready: NonNullable<CheckedRow['ready']>; index: number } => entry.ready !== null,
    )
    .sort((a, b) => a.ready.date.localeCompare(b.ready.date) || a.index - b.index);
  const plans: ImportRowPlan[] = checked.map((entry) => entry.plan);
  for (const { ready, index } of order) {
    const plan = plans[index]!;
    const saved = ledger.get(ready.key) ?? [];
    const earlier = planned.get(ready.key) ?? [];
    const asOfBefore = sumOnOrBefore(saved, ready.date) + sumOnOrBefore(earlier, ready.date);
    const nowBefore = sumAll(saved);
    const delta = plan.mode === 'set' ? ready.minutes - asOfBefore : ready.minutes;
    planned.set(ready.key, [...earlier, { date: ready.date, minutes: delta }]);
    plans[index] = {
      ...plan,
      asOfBefore,
      asOfAfter: asOfBefore + delta,
      nowBefore,
      nowAfter: nowBefore + sumAll(earlier) + delta,
      delta,
    };
  }
  return {
    rows: plans,
    ok: plans.filter((row) => !row.error && row.delta !== 0).length,
    unchanged: plans.filter((row) => !row.error && row.delta === 0).length,
    errors: plans.filter((row) => row.error).length,
  };
}

/** The date for rows of a file with no as of column: the batch date when it is real, else today. */
function batchDate(asOf: string | null | undefined): string {
  if (!asOf || !isRealDate(asOf)) return todayInZone('UTC');
  if (asOf > addDays(todayInZone('UTC'), 1))
    throw invalid(`The as of date ${asOf} is after today. Use the date the balances are true on.`);
  return asOf;
}

/** Checks a balance file. Writes nothing. */
export const checkBalanceImport = scoped(async function checkBalanceImport(
  ctx: DomainContext,
  rows: readonly ImportRowInput[],
  options: { readonly asOf?: string | null } = {},
): Promise<ImportCheck> {
  await requireCrew(ctx, 'timeoff:balance');
  return planImport(db, ctx.orgId, rows, batchDate(options.asOf));
});

/** Saves the rows that check out (rows with a problem are skipped) as one batch. */
export const commitBalanceImport = scoped(async function commitBalanceImport(
  ctx: DomainContext,
  input: {
    readonly rows: readonly ImportRowInput[];
    readonly fileName?: string | null;
    readonly asOf?: string | null;
  },
): Promise<{ readonly importRef: string; readonly saved: number; readonly skipped: number }> {
  await requireCrew(ctx, 'timeoff:balance');
  return inTx(async (tx) => {
    const check = await planImport(tx, ctx.orgId, input.rows, batchDate(input.asOf));
    const good = check.rows.filter(
      (row) => !row.error && row.delta !== 0 && row.personId && row.typeId && row.onDate,
    );
    if (good.length === 0)
      throw invalid(
        check.errors > 0
          ? 'No row can be saved. Fix the rows with a problem and try again.'
          : 'Every balance in the file is already what it says. Nothing to save.',
      );
    const importRef = randomUUID();
    const fileNote = cutText(cleanText(input.fileName), 120) ?? 'balance file';
    await tx.insert(timeOffLedger).values(
      good.map((row) => ({
        orgId: ctx.orgId,
        personId: row.personId!,
        typeId: row.typeId!,
        entryDate: row.onDate!,
        minutes: row.delta,
        reason: 'import',
        note: row.note ?? `From ${fileNote}`,
        importRef,
        createdBy: ctx.userId,
      })),
    );
    await logActivity(tx, ctx, {
      verb: 'timeoff.balances_imported',
      entityType: 'time_off_import',
      entityId: importRef,
      after: { file: fileNote, saved: good.length, skipped: check.errors, unchanged: check.unchanged },
    });
    return { importRef, saved: good.length, skipped: check.errors };
  });
});

export interface BalanceImportDto {
  readonly importRef: string;
  readonly at: string;
  readonly rows: number;
  readonly note: string | null;
  readonly canUndo: boolean;
}

/** Balance files saved in the last 30 days. */
export const listBalanceImports = scoped(async function listBalanceImports(
  ctx: DomainContext,
): Promise<BalanceImportDto[]> {
  await requireCrew(ctx, 'timeoff:balance');
  const since = new Date(Date.now() - 30 * 86_400_000);
  const rows = await db
    .select({
      importRef: timeOffLedger.importRef,
      at: sql<Date>`min(${timeOffLedger.createdAt})`,
      rows: sql<number>`count(*)::int`,
      note: sql<string | null>`min(${timeOffLedger.note})`,
    })
    .from(timeOffLedger)
    .where(
      and(
        eq(timeOffLedger.orgId, ctx.orgId),
        eq(timeOffLedger.reason, 'import'),
        gte(timeOffLedger.createdAt, since),
        sql`${timeOffLedger.importRef} IS NOT NULL`,
      ),
    )
    .groupBy(timeOffLedger.importRef)
    .orderBy(desc(sql`min(${timeOffLedger.createdAt})`));
  return rows.map((row) => {
    const at = new Date(row.at);
    return {
      importRef: row.importRef!,
      at: at.toISOString(),
      rows: Number(row.rows),
      note: row.note,
      canUndo: Date.now() - at.getTime() < UNDO_DAYS * 86_400_000,
    };
  });
});

export const undoBalanceImport = scoped(async function undoBalanceImport(
  ctx: DomainContext,
  importRef: string,
): Promise<{ readonly removed: number }> {
  await requireCrew(ctx, 'timeoff:balance');
  if (!isUuid(importRef)) throw notFound('That import');
  return inTx(async (tx) => {
    const rows = await tx
      .select({ id: timeOffLedger.id, createdAt: timeOffLedger.createdAt })
      .from(timeOffLedger)
      .where(and(eq(timeOffLedger.orgId, ctx.orgId), eq(timeOffLedger.importRef, importRef)));
    if (rows.length === 0) throw notFound('That import');
    if (rows.some((row) => Date.now() - row.createdAt.getTime() >= UNDO_DAYS * 86_400_000))
      throw conflict(`An import can be undone for ${UNDO_DAYS} days. Set the balances by hand instead.`);
    await tx
      .delete(timeOffLedger)
      .where(and(eq(timeOffLedger.orgId, ctx.orgId), eq(timeOffLedger.importRef, importRef)));
    await logActivity(tx, ctx, {
      verb: 'timeoff.import_undone',
      entityType: 'time_off_import',
      entityId: importRef,
      before: { rows: rows.length },
    });
    return { removed: rows.length };
  });
});

// Types ------------------------------------------------------------------------------------------

export interface TimeOffTypeDto {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly paid: boolean;
  readonly usesBalance: boolean;
  readonly color: string | null;
  readonly version: number;
}

export const toTypeDto = (row: TimeOffTypeRecord): TimeOffTypeDto => ({
  id: row.id,
  code: row.code,
  name: row.name,
  paid: row.paid,
  usesBalance: row.usesBalance,
  color: row.color,
  version: row.version,
});

export const listTimeOffTypes = scoped(async function listTimeOffTypes(
  ctx: DomainContext,
): Promise<TimeOffTypeDto[]> {
  return (await ensureTimeOffTypes(db, ctx.orgId)).map(toTypeDto);
});

export const saveTimeOffType = scoped(async function saveTimeOffType(
  ctx: DomainContext,
  input: {
    readonly id?: string | null;
    readonly code: string;
    readonly name: string;
    readonly paid: boolean;
    readonly usesBalance: boolean;
    readonly color?: string | null;
    readonly version?: number | null;
  },
): Promise<{ readonly id: string }> {
  await requireCrew(ctx, 'settings:manage');
  const code = input.code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '');
  const name = input.name.trim();
  if (!/^[A-Z][A-Z0-9_]{0,11}$/.test(code))
    throw invalid('A code is 1 to 12 capital letters or digits, starting with a letter, like PTO.', {
      code: 'Like PTO or BEREAVE.',
    });
  if (name.length < 1 || name.length > 60) throw invalid('Give it a name.', { name: 'Type a name.' });
  const color = input.color && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : null;
  return inTx(async (tx) => {
    const types = await ensureTimeOffTypes(tx, ctx.orgId);
    if (types.some((type) => type.code === code && type.id !== input.id))
      throw conflict('Another kind of time off already uses that code.');
    if (input.id) {
      const current = types.find((type) => type.id === input.id);
      if (!current) throw notFound('That kind of time off');
      assertVersion(current.version, input.version);
      await tx
        .update(timeOffTypes)
        .set({
          code,
          name,
          paid: input.paid,
          usesBalance: input.usesBalance,
          color,
          version: current.version + 1,
          updatedAt: new Date(),
        })
        .where(and(eq(timeOffTypes.orgId, ctx.orgId), eq(timeOffTypes.id, current.id)));
      await logActivity(tx, ctx, {
        verb: 'timeoff.type_changed',
        entityType: 'time_off_type',
        entityId: current.id,
        before: toTypeDto(current) as unknown as Record<string, unknown>,
        after: { code, name, paid: input.paid, usesBalance: input.usesBalance },
      });
      return { id: current.id };
    }
    const [made] = await tx
      .insert(timeOffTypes)
      .values({
        orgId: ctx.orgId,
        code,
        name,
        paid: input.paid,
        usesBalance: input.usesBalance,
        color,
        position: types.length,
      })
      .returning({ id: timeOffTypes.id });
    await logActivity(tx, ctx, {
      verb: 'timeoff.type_added',
      entityType: 'time_off_type',
      entityId: made!.id,
      after: { code, name, paid: input.paid, usesBalance: input.usesBalance },
    });
    return { id: made!.id };
  });
});

export const archiveTimeOffType = scoped(async function archiveTimeOffType(
  ctx: DomainContext,
  typeId: string,
): Promise<{ readonly archived: true }> {
  await requireCrew(ctx, 'settings:manage');
  await inTx(async (tx) => {
    const types = await ensureTimeOffTypes(tx, ctx.orgId);
    const current = types.find((type) => type.id === typeId);
    if (!current) throw notFound('That kind of time off');
    if (types.length <= 1) throw conflict('Keep at least one kind of time off.');
    await tx
      .update(timeOffTypes)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(timeOffTypes.orgId, ctx.orgId), eq(timeOffTypes.id, current.id)));
    await logActivity(tx, ctx, {
      verb: 'timeoff.type_archived',
      entityType: 'time_off_type',
      entityId: current.id,
      before: toTypeDto(current) as unknown as Record<string, unknown>,
    });
  });
  return { archived: true };
});

/** The ledger of one person, newest first. */
export async function ledgerOf(executor: Executor, orgId: string, personId: string, limit = 60) {
  return executor
    .select({ entry: timeOffLedger, typeName: timeOffTypes.name })
    .from(timeOffLedger)
    .innerJoin(
      timeOffTypes,
      and(eq(timeOffTypes.orgId, timeOffLedger.orgId), eq(timeOffTypes.id, timeOffLedger.typeId)),
    )
    .where(and(eq(timeOffLedger.orgId, orgId), eq(timeOffLedger.personId, personId)))
    .orderBy(desc(timeOffLedger.createdAt), asc(timeOffLedger.entryDate))
    .limit(limit);
}
