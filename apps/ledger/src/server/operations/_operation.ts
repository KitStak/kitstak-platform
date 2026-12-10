/**
 * An operation is one change (or read) a person can ask for: its input schema and what it runs. The
 * server actions (src/server/actions) and the agent endpoint (src/server/agent) share it, so a token
 * write runs exactly what the screen runs. The domain function checks permissions.
 */
import 'server-only';
import type { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';

export interface Operation<S extends z.ZodType, T> {
  readonly schema: S;
  readonly run: (data: z.output<S>, ctx: DomainContext) => Promise<T>;
}

export function operation<S extends z.ZodType, T>(
  schema: S,
  run: (data: z.output<S>, ctx: DomainContext) => Promise<T>,
): Operation<S, T> {
  return { schema, run };
}
