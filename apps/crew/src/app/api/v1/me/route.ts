/** GET /api/v1/me (SPEC 8.8): user, org, Crew role, site scope, pay sight, linked person, integration availability. */
import { crewAvailability } from '@kitstak/crew-bridge';
import { db } from '@/server/db';
import { crewAccessFor } from '@/server/domain/access';
import { siblingStates, siblingTableExists } from '@/server/integrations/sibling';
import { apiRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(
  async ({ ctx, context }) => {
    const [access, siblings, crew, ledger] = await Promise.all([
      crewAccessFor(ctx),
      siblingStates(ctx.orgId),
      crewAvailability(db),
      siblingTableExists('ledger.accounts'),
    ]);
    const on = (app: keyof typeof siblings): boolean => siblings[app].state === 'connected';
    return {
      user: context.user,
      org: { id: context.org.id, name: context.org.name, slug: context.org.slug },
      crewRole: access.role,
      siteIds: access.siteIds,
      canSeePay: access.canSeePay,
      canSeePrivate: access.canSeePrivate,
      linkedPersonId: access.linkedPersonId,
      // Pulse, Projects, WMS, CRM: on this workspace's plan and their schema is here. Ledger: its schema is here. False on any error.
      integrations: {
        crew: crew.installed,
        pulse: on('pulse'),
        projects: on('projects'),
        wms: on('wms'),
        crm: on('crm'),
        ledger,
      },
    };
  },
  { permission: 'membership' },
);
