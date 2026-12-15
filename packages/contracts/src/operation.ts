import type { z } from 'zod';

/** Share the schema and handler between server actions and agent endpoints.
 * Apps bind their own context. Domain handlers still enforce permissions. */
export interface Operation<Context, S extends z.ZodType, T> {
  readonly schema: S;
  readonly run: (data: z.output<S>, ctx: Context) => Promise<T>;
}

export function operationsFor<Context>() {
  return function operation<S extends z.ZodType, T>(
    schema: S,
    run: Operation<Context, S, T>['run'],
  ): Operation<Context, S, T> {
    return { schema, run };
  };
}
