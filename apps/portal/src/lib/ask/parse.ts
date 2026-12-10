/**
 * Reads a typed question by fixed rules, with no model: trigger words say what kind of question it
 * is, the period words say when, and what is left is the name it is about. The name is only text
 * here. The server looks it up among the records the person may see.
 */
import { DEFAULT_PERIOD_WORDS, parsePeriod, type Day, type Period } from './period';

/** The kinds of question the box can answer. */
export type AskIntent = 'pulse.profit' | 'overhead';

/** The number a question asks for. An overhead question asks for the overhead of the whole company. */
export type AskFocus = 'profit' | 'margin' | 'overhead';

export interface ParsedQuestion {
  readonly intent: AskIntent;
  readonly focus: AskFocus;
  /** The name the question is about, lower case. Empty when it names nobody: the whole company. Always empty for overhead. */
  readonly entityText: string;
  readonly period: Period;
  /** False when the question named no period and got the default one. */
  readonly periodNamed: boolean;
}

/** A question is a sentence, not a pasted page. */
export const MAX_QUESTION_LENGTH = 160;

/**
 * The words that make a question one about profit. Whole words only, so "nonprofit" and "marginal"
 * are names. "Make" counts only as "make money" or "make on / from / off", so "made in oregon" is a name.
 */
const PROFIT_TRIGGER = new RegExp(
  '(?<![\\w-])(?:' +
    [
      'profitability',
      'profitable',
      'profits?',
      'margins?',
      '(?:make|made|making|earn|earned) money',
      '(?:make|made|earn|earned)(?= (?:on|from|off) )',
    ].join('|') +
    ')(?![\\w-])',
);

/**
 * The words that make a question one about overhead: what it costs to keep the doors open. Read
 * before the profit words, so "overhead" is never taken for a customer's name.
 */
const OVERHEAD_TRIGGER = /(?<![\w-])(?:overheads?|(?:fixed|company|running) (?:costs?|expenses?))(?![\w-])/;

/** Words of the question itself, dropped from the ends of what stands before the trigger. */
const QUESTION_WORDS = new Set(
  (
    "what what's whats was is are were our the on for from of off did do does we i you make made how much many with show me give tell " +
    'please customer client total overall gross net a an to have has had been us my their by and in at can could get got see'
  ).split(' '),
);
/** Only these are dropped from the start of what follows the trigger: there a name may start with any other word. */
const LEADING_WORDS = new Set(
  'on for from of off with the at in a an our is was are were customer client did we'.split(' '),
);
const TRAILING_WORDS = new Set(
  'please was is are were look looks like been make made earn earned do did have has had'.split(' '),
);

function words(text: string): string[] {
  return (
    text
      .replace(/[?!,;:"]+/g, ' ')
      .split(/\s+/)
      // "acme's" is Acme, and "co." is Co: neither mark is part of what a name is found by.
      .map((word) => word.replace(/['\u2019]s$/, '').replace(/\.+$/, ''))
      .filter(Boolean)
  );
}

function trimWords(
  list: readonly string[],
  leading: ReadonlySet<string>,
  trailing: ReadonlySet<string>,
): string[] {
  let start = 0;
  let end = list.length;
  while (start < end && leading.has(list[start]!)) start += 1;
  while (end > start && trailing.has(list[end - 1]!)) end -= 1;
  return list.slice(start, end);
}

/** Text that reads like a question, whether or not the box knows it. Such text gets an Ask row, and a miss is logged. */
export function looksLikeQuestion(raw: string): boolean {
  const text = raw.trim().toLowerCase();
  if (text.length < 8 || text.length > MAX_QUESTION_LENGTH || !text.includes(' ')) return false;
  return (
    text.endsWith('?') ||
    /^(?:what|whats|what's|how|who|which|when|where|why|did|do|does|is|are|was|were|show me|tell me|list) /.test(
      text,
    )
  );
}

/** The question as its parts, or null when the text is not a question the box knows. */
export function parseQuestion(raw: unknown, today: Day): ParsedQuestion | null {
  if (typeof raw !== 'string' || raw.length > MAX_QUESTION_LENGTH) return null;
  const text = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  const found = parsePeriod(text, today);
  const rest = found ? found.rest : text;

  const period = (found ?? parsePeriod(DEFAULT_PERIOD_WORDS, today)!).period;
  // Overhead is the whole company's: any other words are only how the question was put.
  if (OVERHEAD_TRIGGER.test(rest))
    return { intent: 'overhead', focus: 'overhead', entityText: '', period, periodNamed: found !== null };

  const trigger = PROFIT_TRIGGER.exec(rest);
  if (!trigger) return null;
  const before = trimWords(words(rest.slice(0, trigger.index)), QUESTION_WORDS, new Set<string>());
  const after = trimWords(
    words(rest.slice(trigger.index + trigger[0].length)),
    LEADING_WORDS,
    TRAILING_WORDS,
  );

  return {
    intent: 'pulse.profit',
    focus: trigger[0].startsWith('margin') ? 'margin' : 'profit',
    entityText: [...before, ...after].join(' '),
    period,
    periodNamed: found !== null,
  };
}
