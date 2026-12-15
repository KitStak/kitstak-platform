import { apiRoute } from '@/server/http/api';
import { availableTargetTypes, integrationAvailability } from '@/server/integrations';
import { projectUpdates } from '@/server/domain/workflow-updates';

/** Which sibling apps are connected for this org, and which link types the UI may offer. */
export const GET = apiRoute(async ({ ctx, searchParams }) => ({
  ...(await integrationAvailability(ctx)),
  ...(searchParams.get('updates') === '1' ? { updates: await projectUpdates(ctx) } : {}),
  targetTypes: await availableTargetTypes(ctx),
}));
