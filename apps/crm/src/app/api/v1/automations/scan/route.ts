import { z } from 'zod';
import { withApi } from '@/server/api';
import { runDateArrivedScan } from '@/server/automations-engine/scan';
import { runLedgerPastDueScan } from '@/server/services/ledger-bridge';
import { svc } from '../../_lib/route-helpers';

/**
 * Scheduled trigger scan for the caller's org: "Date arrives", then the KitStak Ledger "An account
 * is past due" trigger. Idempotent per automation/item/day, so a scheduler can call it every few
 * minutes. Runs as the system (attributed to the automation).
 */
export const POST = withApi(
  {
    permission: 'automation:write',
    rateLimit: 'heavy',
    body: z.object({ date: z.iso.date().optional() }).optional(),
  },
  async (ctx) => {
    const system = { ...svc(ctx), userId: null };
    const dates = await runDateArrivedScan(system, ctx.body?.date);
    const pastDue = await runLedgerPastDueScan(system, ctx.body?.date);
    return {
      ...dates,
      automationsScanned: dates.automationsScanned + pastDue.automationsScanned,
      runs: [...dates.runs, ...pastDue.runs],
    };
  },
);
