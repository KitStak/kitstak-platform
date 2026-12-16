/** POST /api/v1/kiosk/identify (SPEC 6.2): badge or number and PIN, online. 5 wrong PINs lock a person for 5 minutes. */
import { z } from 'zod';
import { kioskIdentify } from '@/server/domain/kiosk-public';
import { kioskRoute } from '@/server/http/kiosk';

export const dynamic = 'force-dynamic';

export const POST = kioskRoute(
  z.object({
    number: z.string().max(40).nullable().optional(),
    badge: z.string().max(200).nullable().optional(),
    pin: z
      .string()
      .regex(/^\d{0,6}$/)
      .nullable()
      .optional(),
  }),
  { permission: 'crew.self.clock', limit: 40 },
  (token, data, permission) => kioskIdentify(token, data, permission),
);
