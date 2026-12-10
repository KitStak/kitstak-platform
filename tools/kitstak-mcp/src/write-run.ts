/**
 * The rule every write tool follows. `dry_run` is true unless the caller says false, and false is
 * refused until a dry run of exactly the same change has passed in this session. The save uses that
 * dry run up, so repeating a save (after a timeout, say) needs a new look first. A dry run is the real
 * write, rolled back by the app.
 */
import { z } from 'zod';
import { AppApiError } from './app-api.js';
import { fail, json } from './util.js';

export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
/** Overwrites something or hides a record. Nothing is ever deleted. */
export const CHANGE = { ...WRITE, destructiveHint: true };
export const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const dryRunArg = z
  .boolean()
  .optional()
  .describe(
    'Default true: check the change and save nothing. Pass false to save, after a dry run of exactly this change passed.',
  );

export type ToolReply = ReturnType<typeof json>;
export type ToolArgs = Readonly<Record<string, unknown>> & { readonly dry_run?: boolean };
/** Sends one change through `send`, as a dry run or for real. */
export type Saver = <T>(send: (dryRun: boolean) => Promise<T>) => Promise<T>;

/** A problem to show in plain words. Nothing was sent, or the app refused it. */
export class Refusal extends Error {}

export type Runner = (
  tool: string,
  args: ToolArgs,
  work: (save: Saver, dryRun: boolean) => Promise<Record<string, unknown>>,
) => Promise<ToolReply>;

export function createRunner(): Runner {
  const passed = new Set<string>();
  return async (tool, args, work) => {
    const dryRun = args.dry_run !== false;
    const key = JSON.stringify([tool, canonical({ ...args, dry_run: undefined })]);
    let saved = false;
    const save: Saver = async (send) => {
      // Used up before it is sent: after a save whose answer is lost, the next try starts with a look.
      if (!dryRun) passed.delete(key);
      const reply = await send(dryRun);
      saved = !dryRun;
      return reply;
    };
    try {
      if (!dryRun && !passed.has(key)) {
        throw new Refusal(
          `Do a dry run of exactly this change first (${tool} with the same values, dry_run left out), then pass dry_run: false.`,
        );
      }
      const result = await work(save, dryRun);
      if (dryRun) passed.add(key);
      return json(
        dryRun ? { dry_run: true, saved: false, ...result } : { dry_run: false, saved: true, ...result },
      );
    } catch (error: unknown) {
      // The app confirmed the save, so whatever failed after it must not look like a failed save.
      if (saved)
        return json({
          dry_run: false,
          saved: true,
          note: 'Saved, but the answer could not be read. Look the record up; do not save it again.',
        });
      return refusalReply(error);
    }
  };
}

/** A read tool: its answer, or plain words for what went wrong. */
export async function answer(work: () => Promise<unknown>): Promise<ToolReply> {
  try {
    return json(await work());
  } catch (error: unknown) {
    return refusalReply(error);
  }
}

/** The same value with object keys in one order, so two equal changes compare equal. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  return Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, entry]) => [name, canonical(entry)]);
}

function refusalReply(error: unknown): ToolReply {
  if (error instanceof Refusal || error instanceof AppApiError) return fail(error.message) as ToolReply;
  throw error;
}
