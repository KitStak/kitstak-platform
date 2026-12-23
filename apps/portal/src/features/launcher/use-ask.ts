'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { readApiError } from '@kitstak/contracts/api-error';
import type { Day, Period } from '@/lib/ask/period';
import type { AskResponse } from '@/lib/ask/types';

export const ASK_ENDPOINT = '/api/ask';
export const ASK_FEEDBACK_ENDPOINT = '/api/ask/feedback';
const ASK_FAILED = 'That question could not be answered right now. Try again in a moment.';

/** What narrows a question after it was asked: the customer picked, the period picked. */
export interface AskChanges {
  readonly clientId?: string;
  readonly period?: Period;
}

export interface AskState {
  /** 'idle': nothing asked. 'loading': asked, no answer yet. 'done': `response` is the answer. */
  readonly status: 'idle' | 'loading' | 'done';
  /** The question the panel is about. */
  readonly question: string | null;
  readonly changes: AskChanges;
  /** The last answer. Kept while the next one loads, so the panel does not jump. */
  readonly response: AskResponse | null;
}

const IDLE: AskState = { status: 'idle', question: null, changes: {}, response: null };

/** The calendar day where the person sits, for an organization that has set no time zone. */
export function browserToday(now: Date = new Date()): Day {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

function isoDay(day: Day): string {
  return `${day.year}-${String(day.month).padStart(2, '0')}-${String(day.day).padStart(2, '0')}`;
}

function isAskResponse(value: unknown): value is AskResponse {
  return typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean';
}

/**
 * Asks the question endpoint and keeps its answer. A newer question drops the answer to an older
 * one. The text goes in the request body, never the address.
 */
export function useAsk(): {
  readonly state: AskState;
  readonly ask: (question: string, changes?: AskChanges) => void;
  readonly clear: () => void;
} {
  const [state, setState] = useState<AskState>(IDLE);
  const running = useRef<AbortController | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  const ask = useCallback((question: string, changes: AskChanges = {}) => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setState((before) => ({
      status: 'loading',
      question,
      changes,
      response: before.question === question ? before.response : null,
    }));
    fetch(ASK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        q: question,
        clientId: changes.clientId,
        from: changes.period?.from,
        to: changes.period?.to,
        today: isoDay(browserToday()),
      }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const body: unknown = await response.json();
        if (!isAskResponse(body)) throw new Error('The answer was not in the expected shape.');
        // A refusal is read through the shared reader, so an older plain string still shows.
        const answered: AskResponse = body.ok
          ? body
          : { ok: false, error: readApiError(response.status, body) };
        setState({ status: 'done', question, changes, response: answered });
      })
      .catch(() => {
        // A newer question took over: its own request reports.
        if (controller.signal.aborted) return;
        setState({
          status: 'done',
          question,
          changes,
          response: { ok: false, error: { code: 'NETWORK', message: ASK_FAILED } },
        });
      });
  }, []);

  const clear = useCallback(() => {
    running.current?.abort();
    setState(IDLE);
  }, []);

  return { state, ask, clear };
}

/** Thumbs up or down on an answer. Nothing waits for it. */
export function sendAskFeedback(logId: string, helpful: boolean): void {
  void fetch(ASK_FEEDBACK_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: logId, helpful }),
    keepalive: true,
  }).catch(() => {
    // The thumbs tune the questions. Losing one is not worth a word to the person.
  });
}
