'use server';
/**
 * Accounting tool actions (docs/ledger/SPEC.md 8): match accounts, start date and tax approach,
 * send now, check for changes, send again, conflicts, made in QuickBooks, the totals check, pause,
 * disconnect and start fresh. The domain checks `sync:manage` (the totals check also takes
 * `period:close`).
 */
import { z } from 'zod';
import { checkParity, type ParityReport } from '@/server/domain/sync-parity';
import {
  disconnect,
  dropPendingCompany,
  saveSyncSettings,
  setPaused,
  startFresh,
} from '@/server/domain/sync-connection';
import { saveMapping, type MappingSaved } from '@/server/domain/sync-mapping';
import {
  bringIntoLedger,
  ignoreRemote,
  readRemoteChanges,
  resolveConflict,
} from '@/server/domain/sync-remote';
import { sendAgain, sendAgainRange } from '@/server/domain/sync-resend';
import { runSyncWorker, type WorkerResult } from '@/server/domain/sync-worker';
import { requireRight } from '@/server/domain/access';
import { runAction, type ActionResult } from './_action';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month.');
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');
const taxMode = z.enum(['item_liability', 'clearing_journal']);
const choice = z.object({ id: z.uuid(), choice: z.string().max(64) });

export async function saveMappingAction(input: {
  accounts: { id: string; choice: string }[];
  terms: { id: string; choice: string }[];
  parties: { kind: 'customer' | 'vendor'; id: string; choice: string }[];
  openings: { kind: 'invoice' | 'bill'; id: string; choice: string }[];
  startDate: string;
  taxMode: 'item_liability' | 'clearing_journal';
}): Promise<ActionResult<MappingSaved>> {
  return runAction(
    z.object({
      accounts: z.array(choice).max(2000),
      terms: z.array(choice).max(500),
      parties: z.array(choice.extend({ kind: z.enum(['customer', 'vendor']) })).max(20000),
      openings: z.array(choice.extend({ kind: z.enum(['invoice', 'bill']) })).max(20000),
      startDate: iso,
      taxMode,
    }),
    input,
    (data, ctx) => saveMapping(ctx, data),
    { permission: 'sync:manage' },
  );
}

export async function saveSyncSettingsAction(input: {
  startDate: string;
  taxMode: 'item_liability' | 'clearing_journal';
}): Promise<ActionResult<void>> {
  return runAction(z.object({ startDate: iso, taxMode }), input, (data, ctx) => saveSyncSettings(ctx, data), {
    permission: 'sync:manage',
  });
}

export async function sendNowAction(): Promise<ActionResult<WorkerResult>> {
  return runAction(
    z.object({}),
    {},
    async (_data, ctx) => {
      await requireRight(ctx, 'sync:manage');
      return runSyncWorker(ctx, { limit: 200 });
    },
    { permission: 'sync:manage' },
  );
}

export async function checkChangesAction(): Promise<
  ActionResult<{ conflicts: number; madeInRemote: number }>
> {
  return runAction(
    z.object({}),
    {},
    async (_data, ctx) => {
      await requireRight(ctx, 'sync:manage');
      const result = await readRemoteChanges(ctx, { force: true, settleSeconds: 0 });
      return { conflicts: result.conflicts, madeInRemote: result.madeInRemote };
    },
    { permission: 'sync:manage' },
  );
}

export async function sendAgainAction(input: {
  localType: string;
  localId: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ localType: z.string().max(40), localId: z.uuid() }),
    input,
    (data, ctx) => sendAgain(ctx, data.localType, data.localId),
    { permission: 'sync:manage' },
  );
}

export async function sendAgainRangeAction(input: { month: string | null }): Promise<ActionResult<number>> {
  return runAction(
    z.object({ month: month.nullable() }),
    input,
    (data, ctx) => sendAgainRange(ctx, data.month),
    { permission: 'sync:manage' },
  );
}

export async function resolveConflictAction(input: {
  id: string;
  choice: 'send_ledger' | 'keep_remote';
  note: string | null;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({
      id: z.uuid(),
      choice: z.enum(['send_ledger', 'keep_remote']),
      note: z.string().max(500).nullable(),
    }),
    input,
    (data, ctx) => resolveConflict(ctx, data.id, data.choice, data.note),
    { permission: 'sync:manage' },
  );
}

export async function bringInAction(input: {
  id: string;
}): Promise<ActionResult<{ localType: string; localId: string }>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => bringIntoLedger(ctx, data.id), {
    permission: 'sync:manage',
  });
}

export async function ignoreRemoteAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => ignoreRemote(ctx, data.id), {
    permission: 'sync:manage',
  });
}

export async function checkParityAction(input: { month: string }): Promise<ActionResult<ParityReport>> {
  return runAction(z.object({ month }), input, (data, ctx) => checkParity(ctx, data.month), {
    permission: ['period:close', 'sync:manage'],
  });
}

export async function setPausedAction(input: { paused: boolean }): Promise<ActionResult<void>> {
  return runAction(z.object({ paused: z.boolean() }), input, (data, ctx) => setPaused(ctx, data.paused), {
    permission: 'sync:manage',
  });
}

export async function disconnectAction(): Promise<ActionResult<void>> {
  return runAction(z.object({}), {}, (_data, ctx) => disconnect(ctx), { permission: 'sync:manage' });
}

export async function startFreshAction(input: { companyName: string }): Promise<ActionResult<void>> {
  return runAction(
    z.object({ companyName: z.string().max(200) }),
    input,
    (data, ctx) => startFresh(ctx, data.companyName),
    { permission: 'sync:manage' },
  );
}

export async function dropPendingCompanyAction(): Promise<ActionResult<void>> {
  return runAction(z.object({}), {}, (_data, ctx) => dropPendingCompany(ctx), { permission: 'sync:manage' });
}
