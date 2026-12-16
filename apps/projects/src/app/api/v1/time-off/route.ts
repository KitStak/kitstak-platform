import { apiRoute } from '@/server/http/api';
import { readCrewTimeOff } from '@/server/integrations/crew-time-off';

/**
 * GET /api/v1/time-off?from=YYYY-MM-DD&to=YYYY-MM-DD&users=<id>,<id> : approved days out from KitStak
 * Crew for the workload (docs/crew/SPEC.md 8.3). `{ available: false, days: [] }` when Crew is not here.
 */
export const GET = apiRoute(
  async ({ ctx, searchParams }) =>
    readCrewTimeOff(ctx, {
      from: searchParams.get('from') ?? '',
      to: searchParams.get('to') ?? '',
      userIds: (searchParams.get('users') ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    }),
  { permission: 'core.org.read', planRead: true },
);
