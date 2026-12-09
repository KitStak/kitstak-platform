/**
 * Wake Projects to drain one org's queued events now (fix list F-44). The CRM queues a "Deal won"
 * event in pm.integration_events, then calls Projects' event route with this token so the recipe
 * runs at once instead of on the next page load or the 5 minute cron.
 *
 * The token is an HMAC of the org id under BETTER_AUTH_SECRET, which every KitStak app shares, so
 * no new secret is needed. It only lets the caller ask Projects to drain events that are already
 * queued for that org; it carries no data and creates nothing.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const EVENT_WAKE_HEADER = 'x-kitstak-wake';

const PURPOSE = 'kitstak:pm-event-wake:v1:';

export function eventWakeToken(secret: string, orgId: string): string {
  return createHmac('sha256', secret).update(`${PURPOSE}${orgId}`).digest('base64url');
}

export function verifyEventWake(secret: string | undefined, orgId: string, token: string | null): boolean {
  if (!secret || !orgId || !token) return false;
  const expected = Buffer.from(eventWakeToken(secret, orgId));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
