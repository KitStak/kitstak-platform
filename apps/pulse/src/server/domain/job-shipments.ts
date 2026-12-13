/**
 * Recent shipments of a job's warehouse client, with tracking, for the job page (SPEC 8.3, fix
 * F-65). Read only: Pulse never writes to the warehouse. The job is tied to its warehouse client by
 * a `wms_client` link. Units shipped per day and the label cost the warehouse paid come in through
 * the warehouse sync (`sync.ts`, step 7); this read shows the orders behind them.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { appUrls } from '@/server/env';
import { orgSiblingLevel } from '@/server/entitlements';
import { listRecentShipments } from '@/server/integrations/wms';
import type { JobShipmentsDTO } from '@/lib/types';
import { rows, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { getJobRowForReader } from './jobs';

export const getJobShipments = scoped(async function getJobShipments(
  ctx: DomainContext,
  ref: string,
): Promise<JobShipmentsDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  const job = await getJobRowForReader(ctx, ref, access);
  const moneyHidden = !access.seesMoney;
  const [link] = await rows<{ target_id: string; cached_title: string | null }>(
    db,
    sql`SELECT target_id, cached_title FROM pulse.job_links WHERE org_id = ${ctx.orgId} AND job_id = ${job.id} AND target_type = 'wms_client' ORDER BY created_at LIMIT 1`,
  );
  if (!link) return { available: false, linked: false, clientName: null, rows: [], moneyHidden };
  // Display only (CR-4 `read`): a view only warehouse still shows its shipments, read only.
  let wmsOn = false;
  try {
    wmsOn = (await orgSiblingLevel(ctx.orgId, ...integration('pulse.wms.jobs', 'read'))) !== 'off';
  } catch {
    wmsOn = false;
  }
  // Links to the warehouse app only when it has an address; the rows read either way.
  const base = wmsOn ? appUrls().wms || null : null;
  const shipments = wmsOn ? await listRecentShipments(ctx, link.target_id, 20, 'read') : null;
  if (!shipments)
    return { available: false, linked: true, clientName: link.cached_title, rows: [], moneyHidden };
  return {
    available: true,
    linked: true,
    clientName: link.cached_title,
    moneyHidden,
    rows: shipments.map((row) => ({
      orderId: row.orderId,
      orderCode: row.orderCode,
      shippedOn: row.shippedOn,
      status: row.status,
      carrier: row.carrier,
      service: row.service,
      trackingNumber: row.trackingNumber,
      units: row.units,
      labelCents: moneyHidden ? null : row.labelCents,
      paidByWarehouse: row.warehousePays,
      url: base ? `${base}${row.path}` : null,
    })),
  };
});
