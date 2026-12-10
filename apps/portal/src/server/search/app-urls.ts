import type { Module } from '@kitstak/entitlements';
import { env } from '@/server/env';

/** Where each app lives, without a trailing slash. */
export function appUrls(): Record<Module, string> {
  const clean = (url: string): string => url.replace(/\/+$/, '');
  return {
    crm: clean(env.NEXT_PUBLIC_CRM_URL),
    wms: clean(env.NEXT_PUBLIC_WMS_URL),
    projects: clean(env.NEXT_PUBLIC_PROJECTS_URL),
    pulse: clean(env.NEXT_PUBLIC_PULSE_URL),
    crew: clean(env.NEXT_PUBLIC_CREW_URL),
    ledger: clean(env.NEXT_PUBLIC_LEDGER_URL),
  };
}
