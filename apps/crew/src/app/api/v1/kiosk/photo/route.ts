/** POST /api/v1/kiosk/photo (SPEC 6.2): the small JPEG taken with a punch, by client_ref. */
import { z } from 'zod';
import { kioskPhoto, PHOTO_MAX_BYTES } from '@/server/domain/kiosk-public';
import { kioskRoute } from '@/server/http/kiosk';

export const dynamic = 'force-dynamic';

export const POST = kioskRoute(
  z.object({
    clientRef: z.string().min(8).max(80),
    jpegBase64: z.string().max(Math.ceil((PHOTO_MAX_BYTES * 4) / 3) + 8),
  }),
  { permission: 'crew.self.clock', limit: 120 },
  (token, data, permission) => kioskPhoto(token, data, permission),
);
