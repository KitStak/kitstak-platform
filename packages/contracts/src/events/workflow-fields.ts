import { z } from 'zod';
export const id = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim());
export const units = z.int().nonnegative();
export const currency = z.string().regex(/^[A-Z]{3}$/);
// JSON decimal strings preserve all PostgreSQL bigint cents across JS consumers.
export const cents = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine((v) => v.padStart(19, '0') <= '9223372036854775807');
export function envelope<const E extends string, const A extends string, const S extends string>(
  entity: E,
  action: A,
  source: S,
) {
  return {
    type: z.literal(`${entity}.${action}.v1` as const),
    source: z.literal(source),
    eventId: z.uuid(),
    tenantId: z.uuid(),
    actorId: z.uuid().nullable(),
    entityType: z.literal(entity),
    entityId: id,
    entityVersion: units.nullable(),
    occurredAt: z.iso.datetime(),
  };
}
