/**
 * Operations with an extra check for a platform API token: where the screen's own checks would let a
 * script write over something the activity log does not keep, or change a row it did not know about.
 * They run inside the write's transaction, so the check and the write see the same rows.
 */
import 'server-only';
import { getJobPlans, listJobPrices, listPaidHours, resolveSite } from '@/server/domain';
import { conflict, forbidden, invalid } from '@/server/errors';
import { operation } from '@/server/operations/_operation';
import { saveCostOperation, saveRevenueOperation, saveVasEntryOperation } from '@/server/operations/entries';
import { savePlanOperation, setJobPriceOperation } from '@/server/operations/jobs';
import { savePaidHoursOperation } from '@/server/operations/log';

/** Activity keeps the totals of a plan, not its lines or its note, so a token may fill those but not replace them (W7). */
export const guardedSavePlan = operation(savePlanOperation.schema, async (data, ctx) => {
  const before = (await getJobPlans(ctx, data.jobId))[data.plan];
  if (before) {
    if (before.lines.length > 0)
      throw forbidden('An API token cannot change a plan that has lines. Change it in Pulse.');
    if (before.note && data.input.note !== undefined && data.input.note?.trim() !== before.note)
      throw forbidden('An API token cannot replace the note of a plan. Change it in Pulse.');
    if (data.input.version === undefined || data.input.version === null)
      throw conflict('This job already has that plan. Read the job, then send the version of its plan.');
  }
  return savePlanOperation.run(data, ctx);
});

/** A dated price row that is already there has its note written over, and activity does not keep it. */
export const guardedSetJobPrice = operation(setJobPriceOperation.schema, async (data, ctx) => {
  const notes = new Map(
    (await listJobPrices(ctx, data.jobId)).flatMap((row) =>
      row.note ? [[row.effectiveFrom, row.note] as const] : [],
    ),
  );
  const done = await setJobPriceOperation.run(data, ctx);
  // The day can move out of a closed month, so it is known only after the write. Throwing undoes it.
  const kept = notes.get(done.effectiveFrom);
  if (kept !== undefined && kept !== (data.note ?? '').trim())
    throw forbidden('An API token cannot replace the note of a price. Change that price in Pulse.');
  return done;
});

/** Paid hours are one row per site, day and labor class: saving the same key again changes that row. */
export const guardedSavePaidHours = operation(savePaidHoursOperation.schema, async (data, ctx) => {
  if (data.version === undefined || data.version === null) {
    const site = await resolveSite(ctx, data.siteId);
    const there = await listPaidHours(ctx, { siteId: site.id, from: data.workDate, to: data.workDate });
    if (there.some((row) => row.laborClassId === (data.laborClassId ?? null))) {
      throw conflict(
        'Paid hours are already entered for that day and labor class. Read them, then send their version to change them.',
      );
    }
  }
  return savePaidHoursOperation.run(data, ctx);
});

/**
 * Editing one of these entries works the fields below out again from what is sent, so leaving one out
 * would change it (a job cost would become a company cost). An edit says them all; null is a value.
 */
function assertSays(entry: Readonly<Record<string, unknown>>, names: readonly string[]): void {
  if (entry.id === undefined || entry.id === null) return;
  const missing = names.filter((name) => entry[name] === undefined);
  if (missing.length === 0) return;
  throw invalid(
    'To change an entry, also send the fields that a change works out again.',
    Object.fromEntries(missing.map((name) => [name, 'Send what it is now, or null for none.'])),
  );
}

export const guardedSaveCost = operation(saveCostOperation.schema, async (data, ctx) => {
  assertSays(data, data.jobId ? ['jobId'] : ['jobId', 'clientId', 'siteId']);
  return saveCostOperation.run(data, ctx);
});

export const guardedSaveRevenue = operation(saveRevenueOperation.schema, async (data, ctx) => {
  assertSays(data, ['jobId']);
  return saveRevenueOperation.run(data, ctx);
});

export const guardedSaveServiceEntry = operation(saveVasEntryOperation.schema, async (data, ctx) => {
  assertSays(data, ['jobId', 'hours', 'materialCents']);
  return saveVasEntryOperation.run(data, ctx);
});
