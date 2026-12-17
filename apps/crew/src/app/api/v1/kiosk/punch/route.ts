/** POST /api/v1/kiosk/punch (SPEC 6.2): online or queued, idempotent on client_ref. */
import { z } from 'zod';
import { kioskPunch } from '@/server/domain/kiosk-public';
import { kioskRoute } from '@/server/http/kiosk';
import { PUNCH_KINDS } from '@/lib/time/segments';

export const dynamic = 'force-dynamic';

export const POST = kioskRoute(
  z.object({
    clientRef: z.string().min(8).max(80),
    kind: z.enum(PUNCH_KINDS),
    breakKind: z.enum(['meal', 'rest']).nullable().optional(),
    pulseJobId: z.string().uuid().nullable().optional(),
    areaId: z.string().uuid().nullable().optional(),
    deviceTime: z.string().max(40).nullable().optional(),
    personToken: z.string().max(400).nullable().optional(),
    queued: z
      .object({
        personId: z.string().uuid(),
        via: z.enum(['badge', 'number']).nullable().optional(),
        pinCipher: z.string().max(1000).nullable().optional(),
        keyVersion: z.number().int().min(1).nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
  { permission: 'crew.self.clock', limit: 240 },
  (token, data, permission) => kioskPunch(token, data, permission),
);
