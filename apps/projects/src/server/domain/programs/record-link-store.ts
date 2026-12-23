/**
 * The one place Projects saves a record link (`core.record_links`). A CRM deal or account on either
 * side has to be a live record of the workspace on a board the CRM would show this person (AZ-03),
 * so a new way to link a record cannot leave the check out. `record-link-store.test.ts` keeps
 * `linkRecords` out of every other file of the app.
 */
import 'server-only';
import { linkRecords, type LinkRecordsInput, type RecordLinkRow } from '@kitstak/db/record-links';
import type { Executor } from '@/server/db';
import { assertCrmRecordVisible } from '@/server/integrations/crm';
import type { DomainContext } from '../_shared';
import { shared } from './_program';

export async function storeRecordLink(
  executor: Executor,
  ctx: DomainContext,
  link: Omit<LinkRecordsInput, 'orgId' | 'createdBy'>,
): Promise<RecordLinkRow> {
  for (const ref of [link.from, link.to]) {
    if (ref.type === 'crm_deal') await assertCrmRecordVisible(executor, ctx, ref.id, 'crm_item');
    if (ref.type === 'crm_account') await assertCrmRecordVisible(executor, ctx, ref.id, 'crm_account');
  }
  return linkRecords(shared(executor), { ...link, orgId: ctx.orgId, createdBy: ctx.userId });
}
