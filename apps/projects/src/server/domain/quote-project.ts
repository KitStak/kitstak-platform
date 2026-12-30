import 'server-only';
import { requestAddress } from '@kitstak/auth/request-address';
import { canAccess, CAPABILITIES } from '@kitstak/capabilities';
import { crmNetworkAllows } from '@kitstak/db/crm-viewer';
import { templateAssignment, unscopedAssignments } from '@kitstak/db/member-roles';
import { sql } from 'drizzle-orm';
import { approvedProjectSource, salesEnabled } from '@kitstak/db/sales-workflows';
import { listRecordLinks } from '@kitstak/db/record-links';
import {
  getEntitlementsFresh,
  getModuleAccess,
  isDevAllowAll,
  moduleAccess,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import { db } from '@/server/db';
import { conflict, forbidden, notFound } from '@/server/errors';
import { requireOrg, requireProject } from './access';
import type { DomainContext } from './_shared';
import { insertProject } from './projects';
import { storeRecordLink } from './programs/record-link-store';

const capability = 'crm.quotes.projects';
async function enabled(reader: EntitlementsDb, org: string) {
  if (isDevAllowAll())
    return (
      (await getModuleAccess(reader, org, 'crm', capability)) === 'full' &&
      (await getModuleAccess(reader, org, 'projects', capability)) === 'full'
    );
  const plans = await getEntitlementsFresh(reader, org, { crm: capability, projects: capability });
  return moduleAccess(plans.crm) === 'full' && moduleAccess(plans.projects) === 'full';
}

/** A GET only previews the approved snapshot. The create action rechecks every gate, then
 * serializes conversion by quote so concurrent confirmations return the same project. */
export async function quoteProject(ctx: DomainContext, quoteId: string, confirmRevision?: string) {
  requireOrg(ctx, 'project:create');
  const quote = quoteId.toLowerCase();
  const { orgId, userId } = ctx;
  if (ctx.actorKind !== 'user') throw forbidden();
  return db.transaction(async (tx) => {
    if (confirmRevision !== undefined)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${orgId + ':quote:' + quote},0))`);
    if (
      !(await salesEnabled(tx, orgId, capability)) ||
      !(await enabled(tx as unknown as EntitlementsDb, orgId))
    )
      throw forbidden();
    const assignments = unscopedAssignments(
      ctx.assignments ??
        [templateAssignment('projects', 'projects.' + ctx.orgRole)].flatMap((grant) =>
          grant ? [grant] : [],
        ),
    );
    if (
      !canAccess(
        { orgId, entitlements: { projects: 'full', crm: 'full' }, settings: { [capability]: true } },
        { apps: ['projects', 'crm'], principal: { kind: 'session', userId, orgId, assignments } },
        { capability, permission: CAPABILITIES[capability].permission },
        { orgId },
      ).allow
    )
      throw forbidden();
    // The quote is CRM data: outside the CRM's allowed network it reads like a quote that is not there.
    if (!(await crmNetworkAllows(tx, orgId, requestAddress))) throw notFound();
    const source = await approvedProjectSource(tx, orgId, userId, quote);
    if (!source) throw notFound();
    const { title, customer, revision } = source;
    const deal = { type: 'crm_deal', id: source.deal_id } as const;
    const prior = (
      await listRecordLinks(tx, orgId, deal, { relation: 'created_from', otherType: 'pm_project' })
    ).find((edge) => edge.meta.quoteId === quote && edge.from.type === 'pm_project');
    if (prior) {
      const { project } = await requireProject(ctx, { id: prior.from.id }, 'project:read', tx);
      return { title, customer, revision, key: project.key };
    }
    if (confirmRevision === undefined) return { title, customer, revision, key: null };
    if (confirmRevision !== revision) throw conflict('The deal or customer changed. Review the quote again.');
    const project = await insertProject(tx, ctx, {
      name: title
        .slice(0, 120)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trim(),
      visibility: 'private',
      status: 'planning',
      crmCustomerId: source.customer_id,
      crmItemId: deal.id,
    });
    const from = { type: 'pm_project', id: project.id } as const;
    await storeRecordLink(tx, ctx, {
      from,
      to: deal,
      relation: 'created_from',
      meta: { quoteId: quote },
    });
    await storeRecordLink(tx, ctx, {
      from,
      to: { type: 'core_customer', id: source.customer_id },
      relation: 'belongs_to',
    });
    return { title, customer, revision, key: project.key };
  });
}
