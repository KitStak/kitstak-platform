import { randomUUID } from 'node:crypto';
import { dealFacts, type Executor } from '@kitstak/db/crm-deal-facts';
import { publishWorkflow } from '@kitstak/events';
import { isWonStage } from '@kitstak/programs-engine/deal';
import type { ValidationColumn } from './cell-validation';
import { stageKindOf } from './crm-model';
import type { ServiceContext } from './context';

/** A single synthetic workspace opts in. Never enable for every tenant on a deployment. */
export function tracksDealWins(ctx: ServiceContext) {
  return (
    (process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test')) &&
    process.env.KITSTAK_DEAL_WON_PREVIEW_ORG === ctx.orgId
  );
}

// Require both CRM and the cross-app contract to agree on the stage.
export function workflowWon(settings: ValidationColumn['settings'], value: unknown) {
  const labelId = (value as { labelId?: unknown } | null)?.labelId;
  if (typeof labelId !== 'string') return false;
  const labels = (settings as { labels?: { id: string; name?: string; isDone?: boolean }[] } | null)?.labels;
  const label = Array.isArray(labels) ? labels.find((entry) => entry.id === labelId) : undefined;
  return !!label && stageKindOf({ ...label, name: label.name ?? '' }) === 'won' && isWonStage(label);
}

/** Called under the item update lock, before publishing realtime or waking legacy recipes.
 * A failed publication aborts the original edit. A retry sees the committed won stage. */
export async function publishDealWin(ctx: ServiceContext, boardId: string, dealId: string) {
  if (ctx.skipAutomations || !ctx.userId || !tracksDealWins(ctx)) return;
  const facts = await dealFacts(ctx.db as unknown as Executor, ctx.orgId, dealId, ctx.userId);
  if (!facts?.won || facts.boardKind !== 'deal') return;
  await publishWorkflow(ctx.db, ctx.orgId, 'crm', {
    type: 'deal.won.v1',
    source: 'crm',
    eventId: randomUUID(),
    tenantId: ctx.orgId,
    actorId: ctx.userId,
    entityType: 'deal',
    entityId: dealId,
    entityVersion: null,
    occurredAt: new Date().toISOString(),
    payload: { dealId, boardId, customerId: facts.coreCustomerId },
  });
}
