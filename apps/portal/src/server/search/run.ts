/**
 * One search across every app the organization can open. Each app is a source that checks its own
 * access rules; this file only decides which sources run, puts their rows in one ranked list, and
 * keeps one broken app from emptying the whole answer.
 */
import 'server-only';
import type { Module } from '@kitstak/entitlements';
import { pagesFor } from '@/lib/search/pages';
import { withAffinity, type PickStat } from '@/lib/search/affinity';
import { rankResults } from '@/lib/search/rank';
import type { SearchResult } from '@/lib/search/types';
import type { SearchContext, SearchSource } from './context';
import { searchCrew } from './sources/crew';
import { searchCrm } from './sources/crm';
import { searchLedger } from './sources/ledger';
import { searchProjects } from './sources/projects';
import { searchPulse } from './sources/pulse';
import { searchWms } from './sources/wms';

/** One slow app must not hold the answer back. Past this it counts as failed for this search. */
export const SOURCE_TIMEOUT_MS = 3_000;

/** Rows the box shows for one query. */
export const SEARCH_RESULT_LIMIT = 10;

export const SEARCH_SOURCES: Readonly<Record<Module, SearchSource>> = {
  crm: searchCrm,
  wms: searchWms,
  projects: searchProjects,
  pulse: searchPulse,
  crew: searchCrew,
  ledger: searchLedger,
};

export interface RunSearchInput {
  readonly ctx: SearchContext;
  /** The apps this organization's plan opens. Nothing is read from any other app. */
  readonly entitled: readonly Module[];
  /** Portal page gates the person passes: 'billing', 'invite'. */
  readonly portalGates: ReadonlySet<string>;
  /** What this person opened before. Their usual records rank first. */
  readonly picks?: readonly PickStat[];
  /** Links this person opens after typing the start of this query. They rank first. */
  readonly shortcuts?: ReadonlySet<string>;
  readonly now?: Date;
  /** Swapped in tests. */
  readonly sources?: Readonly<Record<Module, SearchSource>>;
  readonly timeoutMs?: number;
  /** Wraps every source before it runs: the route puts each in a time limited transaction. */
  readonly wrap?: (source: SearchSource) => SearchSource;
  readonly onSourceError?: (module: Module, error: unknown) => void;
}

export interface RunSearchOutput {
  readonly results: readonly SearchResult[];
  /** Apps whose search failed this time. Their rows are missing from `results`. */
  readonly failed: readonly Module[];
}

/** The source's rows, or a rejection once `ms` have passed. The timer never outlives the source. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function runSearch(input: RunSearchInput): Promise<RunSearchOutput> {
  const sources = input.sources ?? SEARCH_SOURCES;
  const wrap = input.wrap ?? ((source: SearchSource) => source);
  const modules = [...new Set(input.entitled)];
  const settled = await Promise.allSettled(
    modules.map((name) => withTimeout(wrap(sources[name])(input.ctx), input.timeoutMs ?? SOURCE_TIMEOUT_MS)),
  );

  const failed: Module[] = [];
  const found: SearchResult[] = [...pagesFor('portal', input.portalGates, (path) => path)];
  settled.forEach((outcome, index) => {
    const name = modules[index];
    if (name === undefined) return;
    if (outcome.status === 'fulfilled') {
      found.push(...outcome.value);
      return;
    }
    failed.push(name);
    input.onSourceError?.(name, outcome.reason);
  });

  const personal = withAffinity(found, input.picks ?? [], input.now ?? new Date(), input.shortcuts);
  return { results: rankResults(personal, input.ctx.query, SEARCH_RESULT_LIMIT), failed };
}
