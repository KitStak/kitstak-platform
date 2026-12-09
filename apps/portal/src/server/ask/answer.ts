/**
 * Answers one typed question by fixed rules: read what it asks (lib/ask/parse.ts), then run the
 * approved query for that kind of question. No model and no outside service is involved, so the
 * same question over the same data always gets the same answer.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';
import { parseQuestion, type AskIntent } from '@/lib/ask/parse';
import type { Day } from '@/lib/ask/period';
import type { AskRequest } from '@/lib/ask/request';
import { todayInZone } from '@/lib/ask/resolve';
import { ASK_EXAMPLES, type AskOutcome } from '@/lib/ask/types';
import { answerOverhead } from './overhead';
import { answerPulseProfit } from './pulse-profit';

export interface AnswerInput {
  /** The time limited, read only transaction the whole answer runs in. */
  readonly db: KitstakPgExecutor;
  readonly orgId: string;
  readonly userId: string;
  readonly request: AskRequest;
  /** Whether the organization's plan has Pulse. Without it no Pulse table is read. */
  readonly hasPulse: boolean;
  /** Whether the organization's plan has Ledger. Without it no Ledger table is read. */
  readonly hasLedger: boolean;
  readonly pulseUrl: string;
  readonly ledgerUrl: string;
  readonly now?: Date;
}

export interface Answered {
  readonly outcome: AskOutcome;
  /** The kind of question the rules read. null when they knew none. */
  readonly intent: AskIntent | null;
}

const NO_PULSE_PLAN = 'Profit questions need KitStak Pulse, which is not on this organization’s plan.';

/**
 * The day it is for the organization: Pulse's own time zone setting, so "this month" means here
 * what it means on the Profit page. Without one, the day the person's browser said, then UTC.
 */
async function orgToday(input: AnswerInput): Promise<Day> {
  const now = input.now ?? new Date();
  const fallback = input.request.today ?? todayInZone('UTC', now)!;
  if (!input.hasPulse) return fallback;
  const found = await input.db.execute<{ timezone: string | null } & Record<string, unknown>>(
    sql`select s.timezone from pulse.settings s where s.org_id = ${input.orgId}::uuid`,
  );
  const zone = found.rows[0]?.timezone;
  return (typeof zone === 'string' ? todayInZone(zone, now) : null) ?? fallback;
}

export async function answerQuestion(input: AnswerInput): Promise<Answered> {
  const parsed = parseQuestion(input.request.question, await orgToday(input));
  if (parsed === null)
    return { intent: null, outcome: { ok: true, status: 'unknown', examples: ASK_EXAMPLES } };
  if (parsed.intent === 'overhead') {
    const { db, orgId, userId, hasPulse, hasLedger, pulseUrl, ledgerUrl } = input;
    const outcome = await answerOverhead(
      { db, orgId, userId, hasPulse, hasLedger, pulseUrl, ledgerUrl },
      { parsed, period: input.request.period },
    );
    return { intent: parsed.intent, outcome };
  }
  if (!input.hasPulse)
    return { intent: parsed.intent, outcome: { ok: true, status: 'no_access', message: NO_PULSE_PLAN } };
  const outcome = await answerPulseProfit(
    { db: input.db, orgId: input.orgId, userId: input.userId, pulseUrl: input.pulseUrl },
    { parsed, clientId: input.request.clientId, period: input.request.period },
  );
  return { intent: parsed.intent, outcome };
}
