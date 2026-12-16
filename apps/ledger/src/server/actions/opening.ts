'use server';
/** Opening actions (SPEC 7.2): the opening date and the finish that closes Before Ledger for good. */
import { z } from 'zod';
import { finishOpening, setOpeningDate } from '@/server/domain/opening';
import { runAction, type ActionResult } from './_action';

const dateSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the opening date.') });

export async function setOpeningDateAction(input: z.input<typeof dateSchema>): Promise<ActionResult<null>> {
  return runAction(
    dateSchema,
    input,
    async (data, ctx) => {
      await setOpeningDate(ctx, data.date);
      return null;
    },
    { permission: 'settings:manage' },
  );
}

export async function finishOpeningAction(): Promise<ActionResult<{ readonly month: string }>> {
  return runAction(z.object({}), {}, (_data, ctx) => finishOpening(ctx), { permission: 'period:close' });
}
