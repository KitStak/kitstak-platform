/**
 * Completing what is typed in the home page box from past searches: "acm" offers "acme freight"
 * when that is what the person searched for before. The server finds the candidates; this picks one
 * and the box shows the rest of it in grey.
 */

/** A past search that starts with what is typed, and how often and how lately it was run. */
export interface CompletionCandidate {
  readonly query: string;
  readonly uses: number;
  readonly lastUsedAt: Date;
}

/** Fewest typed characters before a completion is offered: "a" would complete to anything. */
export const MIN_COMPLETION_LENGTH = 3;

function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trimStart().toLowerCase();
}

/**
 * The best candidate that continues `typed`, spelled as typed and then the rest in the candidate's
 * own letters ("ACM" + "e freight"). The most used wins, then the latest. null when none continues it.
 */
export function pickCompletion(typed: string, candidates: readonly CompletionCandidate[]): string | null {
  const prefix = squash(typed);
  if (prefix.trim().length < MIN_COMPLETION_LENGTH) return null;
  const best = candidates
    .filter((candidate) => {
      const query = squash(candidate.query);
      return query.length > prefix.length && query.startsWith(prefix);
    })
    .reduce<CompletionCandidate | null>((winner, candidate) => {
      if (winner === null) return candidate;
      if (candidate.uses !== winner.uses) return candidate.uses > winner.uses ? candidate : winner;
      return candidate.lastUsedAt > winner.lastUsedAt ? candidate : winner;
    }, null);
  if (best === null) return null;
  return typed + suffixOf(best.query, prefix);
}

/** The part of `query` after the first `prefix.length` letters, in the query's own spelling. */
function suffixOf(query: string, prefix: string): string {
  const spaced = query.replace(/\s+/g, ' ').trimStart();
  return spaced.slice(prefix.length);
}

/**
 * The grey text to show after what is in the box: the completion's remaining letters, or '' when the
 * completion no longer continues the box (the person typed past it or changed it).
 */
export function completionTail(value: string, completion: string | null): string {
  if (completion === null || value.length === 0 || completion.length <= value.length) return '';
  return completion.slice(0, value.length).toLowerCase() === value.toLowerCase()
    ? completion.slice(value.length)
    : '';
}
