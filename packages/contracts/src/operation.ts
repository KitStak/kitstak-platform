import type { z } from 'zod';

/** A screen and its agent action share validation and a domain handler. Each app
 * binds its own authorized context. The caller parses input before running it. */
export interface Operation<Context, S extends z.ZodType, T> {
  readonly schema: S;
  readonly run: (data: z.output<S>, ctx: Context) => Promise<T>;
}

export function defineOperation<Context>() {
  return function operation<S extends z.ZodType, T>(
    schema: S,
    run: Operation<Context, S, T>['run'],
  ): Operation<Context, S, T> {
    return { schema, run };
  };
}
