/**
 * The second question the box answers: the overhead of the whole company over a period (rent,
 * utilities, equipment, insurance, salaried staff, other). Pulse and Ledger are sold apart, so the
 * answer comes from Pulse when the organization has it and the person may see its money, else from
 * Ledger by the same test, else it says why there is no number (docs/integration/OVERHEAD.md O8).
 *
 * Each app's bridge applies that app's own access rule, read fresh for every question, and names the
 * organization from the session. Nothing here writes.
 */
import 'server-only';
import {
  getOverheadSummary as getLedgerOverhead,
  type BridgeExecutor as LedgerExecutor,
} from '@kitstak/ledger-bridge';
import {
  getOverheadSummary as getPulseOverhead,
  pulseUrls,
  type BridgeExecutor as PulseExecutor,
} from '@kitstak/pulse-bridge';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';
import {
  OVERHEAD_SOURCE_NAMES,
  overheadLines,
  overheadSentence,
  type OverheadSource,
} from '@/lib/ask/overhead';
import type { ParsedQuestion } from '@/lib/ask/parse';
import type { Period } from '@/lib/ask/period';
import type { AskOutcome } from '@/lib/ask/types';

export interface OverheadContext {
  /** The time limited, read only transaction the answer runs in (src/server/search/db.ts). */
  readonly db: KitstakPgExecutor;
  readonly orgId: string;
  readonly userId: string;
  readonly hasPulse: boolean;
  readonly hasLedger: boolean;
  /** Origins of the apps, without a trailing slash. */
  readonly pulseUrl: string;
  readonly ledgerUrl: string;
}

export interface OverheadQuestion {
  readonly parsed: ParsedQuestion;
  /** The period picked on the answer, when one was. */
  readonly period: Period | null;
}

const NO_APP =
  'Overhead questions need KitStak Pulse or KitStak Ledger, and neither is on this organization’s plan.';
const NO_SETUP =
  'Overhead questions need KitStak Pulse or KitStak Ledger, and neither is set up for you in this organization.';
const NO_MONEY: Readonly<Record<OverheadSource, string>> = {
  pulse: 'Your role in Pulse does not include overhead numbers. Ask a Pulse admin if you need them.',
  ledger: 'Your Ledger rights do not include overhead numbers. Ask a Ledger admin if you need them.',
};

/** What both bridges answer, as far as this question reads it. */
interface Summary {
  readonly available: boolean;
  readonly moneyHidden?: boolean;
  readonly totalCents?: number | null;
  readonly byCategory?: readonly { readonly category: string; readonly cents: number | null }[];
  readonly path?: string;
}

type Read =
  | {
      readonly kind: 'numbers';
      readonly totalCents: number;
      readonly byCategory: readonly { readonly category: string; readonly cents: number }[];
      readonly path: string;
    }
  | { readonly kind: 'hidden' }
  | { readonly kind: 'none' };

/** A bridge answer as numbers, or why there are none. A hidden amount is never shown as zero. */
function readSummary(summary: Summary): Read {
  if (!summary.available) return { kind: 'none' };
  if (summary.moneyHidden || summary.totalCents == null || !summary.byCategory) return { kind: 'hidden' };
  const byCategory = summary.byCategory.map((row) => ({ category: row.category, cents: row.cents ?? 0 }));
  return { kind: 'numbers', totalCents: summary.totalCents, byCategory, path: summary.path ?? '/' };
}

async function readFrom(ctx: OverheadContext, source: OverheadSource, period: Period): Promise<Read> {
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  const range = { from: period.from, to: period.to };
  const summary: Summary =
    source === 'pulse'
      ? await getPulseOverhead(ctx.db as unknown as PulseExecutor, who, range)
      : await getLedgerOverhead(ctx.db as unknown as LedgerExecutor, who, range);
  return readSummary(summary);
}

function openHref(ctx: OverheadContext, source: OverheadSource, path: string): string {
  return source === 'pulse'
    ? pulseUrls(ctx.pulseUrl).path(path)
    : `${ctx.ledgerUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

export async function answerOverhead(ctx: OverheadContext, question: OverheadQuestion): Promise<AskOutcome> {
  const sources: OverheadSource[] = [
    ...(ctx.hasPulse ? ['pulse' as const] : []),
    ...(ctx.hasLedger ? ['ledger' as const] : []),
  ];
  if (sources.length === 0) return { ok: true, status: 'no_access', message: NO_APP };

  const period = question.period ?? question.parsed.period;
  let hiddenIn: OverheadSource | null = null;
  for (const source of sources) {
    const read = await readFrom(ctx, source, period);
    if (read.kind === 'hidden') hiddenIn ??= source;
    if (read.kind !== 'numbers') continue;
    const lines = overheadLines(read.byCategory);
    return {
      ok: true,
      status: 'answer',
      answer: {
        intent: 'overhead',
        source,
        period,
        periodNamed: question.period !== null || question.parsed.periodNamed,
        totalCents: read.totalCents,
        lines,
        sentence: overheadSentence({ source, period, totalCents: read.totalCents, lines }),
        openHref: openHref(ctx, source, read.path),
        openLabel: `Open in ${OVERHEAD_SOURCE_NAMES[source]}`,
      },
    };
  }
  return { ok: true, status: 'no_access', message: hiddenIn ? NO_MONEY[hiddenIn] : NO_SETUP };
}
