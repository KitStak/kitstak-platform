import 'server-only';
import type { z } from 'zod';
import { defineOperation, type Operation as SharedOperation } from '@kitstak/contracts/operation';
import type { DomainContext } from '@/server/domain/_shared';

export type Operation<S extends z.ZodType, T> = SharedOperation<DomainContext, S, T>;
export const operation = defineOperation<DomainContext>();
