/**
 * The one path every Crew entity panel takes after its record is found (UX-09, T-25): read who is asking,
 * let `resolvePanel` decide the sections, then run a loader only for those. A loader that throws leaves its
 * section in place with no content, and the other sections still show.
 */
import 'server-only';
import {
  loadPanel,
  panelActor,
  resolvePanel,
  type EntityType,
  type LoadedSection,
  type PanelRecord,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import type { DomainContext } from '@/server/domain/_shared';
import { coreAssignments, panelOrg, type RoleAssignment } from './viewer';

/** Resolves the sections this person gets for one record this request already found, then loads only those. */
export async function panelSections(
  ctx: DomainContext,
  entity: EntityType,
  record: Pick<PanelRecord, 'scopes'>,
  crewRoles: readonly RoleAssignment[],
  loaders: Partial<Record<PanelSectionId, SectionLoader>>,
): Promise<LoadedSection[]> {
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  const [tenant, core] = await Promise.all([panelOrg(ctx.orgId), coreAssignments(who)]);
  const sections = resolvePanel({
    tenant,
    user: panelActor(who, [...core, ...crewRoles]),
    host: 'crew',
    entity,
    record: { orgId: ctx.orgId, scopes: record.scopes },
  });
  return loadPanel(sections, loaders, (id, error) =>
    console.error('[crew] entity panel section read failed', id, error),
  );
}
