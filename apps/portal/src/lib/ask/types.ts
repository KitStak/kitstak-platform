/**
 * What the question endpoint answers with. Shared by the server and the box, so it holds only plain
 * data: money is whole cents, a margin is basis points, a day is YYYY-MM-DD.
 */
import type { ApiError } from '@kitstak/contracts/api-error';
import type { AskFocus, AskIntent } from './parse';
import type { Period } from './period';

/** One line of the table under an answer: a record the number was summed from. */
export interface AskEvidenceRow {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  /** The record in its app. null for a line that is not one record ("Not tied to a job"). */
  readonly href: string | null;
  readonly revenueCents: number;
  readonly costCents: number;
  readonly profitCents: number;
  /** null when there is no revenue to measure a margin against. */
  readonly marginBp: number | null;
}

/** The customer a question is about. */
export interface AskSubject {
  readonly id: string;
  readonly name: string;
}

export interface ProfitAnswer {
  readonly intent: Extract<AskIntent, 'pulse.profit'>;
  /** Which number the question asked for. It is the big one on the card. */
  readonly focus: AskFocus;
  /** null: the whole company. */
  readonly subject: AskSubject | null;
  readonly period: Period;
  /** False when the question named no period and got the default one. */
  readonly periodNamed: boolean;
  readonly revenueCents: number;
  readonly costCents: number;
  readonly profitCents: number;
  readonly marginBp: number | null;
  /** The answer as one sentence, written from a fixed template. */
  readonly sentence: string;
  /** What `rows` are: jobs of the customer, or customers of the company. */
  readonly rowsOf: 'jobs' | 'customers';
  readonly rows: readonly AskEvidenceRow[];
  /** Lines that did not fit in `rows`. Their money is still in the totals. */
  readonly moreRows: number;
  /** The same numbers in the app they come from. */
  readonly openHref: string;
  readonly openLabel: string;
}

/** One company cost category of an overhead answer: rent, salaried staff, and so on. */
export interface OverheadLine {
  readonly category: string;
  readonly label: string;
  readonly cents: number;
}

/** Overhead of the whole company over a period, from Pulse when the organization has it, else from Ledger. */
export interface OverheadAnswer {
  readonly intent: Extract<AskIntent, 'overhead'>;
  /** The app the numbers come from. */
  readonly source: 'pulse' | 'ledger';
  readonly period: Period;
  /** False when the question named no period and got the default one. */
  readonly periodNamed: boolean;
  readonly totalCents: number;
  /** Every category, biggest first, zeros last. */
  readonly lines: readonly OverheadLine[];
  /** The answer as one sentence, written from a fixed template. */
  readonly sentence: string;
  /** The Overhead page of the app the numbers come from. */
  readonly openHref: string;
  readonly openLabel: string;
}

export type AskAnswerBody = ProfitAnswer | OverheadAnswer;

export interface AskChoice {
  readonly id: string;
  readonly name: string;
  readonly detail: string | null;
}

export type AskResponse =
  | {
      readonly ok: true;
      readonly status: 'answer';
      readonly logId: string | null;
      readonly answer: AskAnswerBody;
    }
  /** More than one customer fits the name: "Did you mean". */
  | {
      readonly ok: true;
      readonly status: 'ambiguous';
      readonly logId: string | null;
      readonly entityText: string;
      readonly period: Period;
      readonly choices: readonly AskChoice[];
    }
  | {
      readonly ok: true;
      readonly status: 'not_found';
      readonly logId: string | null;
      readonly entityText: string;
      readonly period: Period;
    }
  /** The person may not see this number, or the organization does not have the app. */
  | {
      readonly ok: true;
      readonly status: 'no_access';
      readonly logId: string | null;
      readonly message: string;
    }
  /** Not a question the box knows yet. */
  | {
      readonly ok: true;
      readonly status: 'unknown';
      readonly logId: string | null;
      readonly examples: readonly string[];
    }
  | { readonly ok: false; readonly error: ApiError };

export type AskStatus = Extract<AskResponse, { ok: true }>['status'];

/** Shown when a question is not one the box knows. Each is a question it answers today. */
export const ASK_EXAMPLES: readonly string[] = [
  'Profit last month',
  'Margin this quarter',
  'Overhead last month',
];

/** An answer before the endpoint adds the id of its log row. */
export type AskOutcome = AskResponse extends infer R
  ? R extends { readonly ok: true }
    ? Omit<R, 'logId'>
    : never
  : never;
