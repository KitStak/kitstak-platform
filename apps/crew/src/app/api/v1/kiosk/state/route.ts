/** POST /api/v1/kiosk/state (SPEC 6.2): roster, areas, jobs, the public key and the server time. Measures clock skew. */
import { z } from 'zod';
import { kioskState } from '@/server/domain/kiosk-public';
import { kioskRoute } from '@/server/http/kiosk';

export const dynamic = 'force-dynamic';

export const POST = kioskRoute(
  z.object({
    deviceTime: z.string().max(40).nullable().optional(),
    appVersion: z.string().max(40).nullable().optional(),
  }),
  { permission: 'crew.self.clock', limit: 60 },
  (token, data, permission) => kioskState(token, data, permission),
);
