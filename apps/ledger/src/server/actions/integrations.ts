'use server';
/**
 * Invoices from the other KitStak apps (docs/ledger/SPEC.md 9.3, 9.4): draft one from an approved
 * WMS bill, or from Pulse work not billed yet. The domain checks `invoice:write`.
 */
import { z } from 'zod';
import { draftFromPulse } from '@/server/domain/pulse-invoices';
import { draftWmsBillNow } from '@/server/domain/wms-bills';
import { invalid } from '@/server/errors';
import { runAction, type ActionResult } from './_action';

export async function draftFromWmsBillAction(input: { billId: string }): Promise<ActionResult<string>> {
  return runAction(z.object({ billId: z.string().min(1).max(64) }), input, async (data, ctx) => {
    const result = await draftWmsBillNow(ctx, data.billId);
    if (result.kind === 'skipped') throw invalid(result.reason);
    return result.invoiceId;
  });
}

export async function draftFromPulseAction(input: { customerId: string; jobIds: string[] }): Promise<ActionResult<string>> {
  return runAction(z.object({ customerId: z.uuid(), jobIds: z.array(z.uuid()).max(200) }), input, (data, ctx) => draftFromPulse(ctx, data.customerId, data.jobIds));
}
