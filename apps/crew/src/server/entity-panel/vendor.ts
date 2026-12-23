/**
 * The vendor panel for a temp agency in Crew (UX-09, T-25). An agency is one shared vendor (`core.vendors`),
 * found by Crew's own agency read (`getAgency`: `person:manage`), so a vendor of another organization, or one
 * that is not an agency, is not found. Only the Core overview has a read here, built from what that read gave
 * this reader; purchasing and payables have no bridge read by vendor yet, so they have no loader and do not show.
 */
import 'server-only';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { crewAccessFor } from '@/server/domain/access';
import { getAgency } from '@/server/domain/agencies';
import { panelSections } from './load';
import { crewRolesAnywhere, type EntityPanelData } from './viewer';

/** The panel for one agency, by its vendor id. */
export const agencyPanel = scoped(async function agencyPanel(
  ctx: DomainContext,
  vendorId: string,
): Promise<EntityPanelData> {
  const { agency } = await getAgency(ctx, vendorId);
  const access = await crewAccessFor(ctx);
  const shared = agency.sharedWith.map((kind) => kind.replace(/_/g, ' ')).join(', ');
  return {
    subject: { kind: 'vendor', name: agency.name },
    // An agency sits at no site: it is the whole company's, so the record names no place.
    sections: await panelSections(ctx, 'vendor', {}, crewRolesAnywhere(access), {
      'core.vendor.overview': async () => ({
        facts: [
          { label: 'Name', value: agency.name },
          ...(agency.email ? [{ label: 'Email', value: agency.email }] : []),
          ...(agency.phone ? [{ label: 'Phone', value: agency.phone }] : []),
          { label: 'Active people', value: String(agency.activePeople) },
          ...(shared ? [{ label: 'Also a vendor for', value: shared }] : []),
        ],
      }),
    }),
  };
});
