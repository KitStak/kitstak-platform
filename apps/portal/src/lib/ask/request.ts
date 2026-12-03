/**
 * Reads what the box sends to the question endpoints. Anything that is not exactly the expected
 * shape is null: the endpoint then answers nothing, and no unchecked value reaches a query.
 */
import { z } from 'zod';
import { MAX_QUESTION_LENGTH } from './parse';
import type { Day, Period } from './period';

/** The oldest day a chosen period may start, and the longest it may run. */
const EARLIEST_DAY = '2000-01-01';
const MAX_PERIOD_DAYS = 3_660;
const MS_PER_DAY = 86_400_000;

function isRealDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const day = z.string().refine(isRealDay);

const askSchema = z
  .object({
    q: z.string().max(MAX_QUESTION_LENGTH * 2),
    clientId: z.uuid().optional(),
    from: day.optional(),
    to: day.optional(),
    today: day.optional(),
  })
  .refine((body) => (body.from === undefined) === (body.to === undefined))
  .refine((body) => {
    if (body.from === undefined || body.to === undefined) return true;
    const days = (Date.parse(body.to) - Date.parse(body.from)) / MS_PER_DAY;
    return body.from >= EARLIEST_DAY && days >= 0 && days <= MAX_PERIOD_DAYS;
  });

export interface AskRequest {
  readonly question: string;
  /** The customer picked from "Did you mean", when one was. */
  readonly clientId: string | null;
  /** The period picked on the answer, when one was. It replaces the one in the question. */
  readonly period: Period | null;
  /** The day it is where the person sits, used when the organization has no time zone of its own. */
  readonly today: Day | null;
}

function toDay(value: string): Day {
  const [year, month, dayOfMonth] = value.split('-').map(Number) as [number, number, number];
  return { year, month, day: dayOfMonth };
}

export function parseAskRequest(body: unknown): AskRequest | null {
  const parsed = askSchema.safeParse(body);
  if (!parsed.success) return null;
  const question = parsed.data.q.replace(/\s+/g, ' ').trim();
  if (question.length < 2 || question.length > MAX_QUESTION_LENGTH) return null;
  const { clientId, from, to, today } = parsed.data;
  return {
    question,
    clientId: clientId ?? null,
    period: from !== undefined && to !== undefined ? { from, to } : null,
    today: today !== undefined ? toDay(today) : null,
  };
}

const feedbackSchema = z.object({ id: z.uuid(), helpful: z.boolean() });

export interface AskFeedback {
  readonly id: string;
  readonly helpful: boolean;
}

export function parseFeedbackRequest(body: unknown): AskFeedback | null {
  const parsed = feedbackSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}
