import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ORDER_PERMISSIONS } from '@/lib/grid-defs/orders/shipment-orders';
import { getAuthContext } from '@/server/auth/context';
import { requirePagePermission } from '@/server/auth/permissions';
import { getAppDb } from '@/server/api/db';
import { getOrderDetail } from '@/server/repositories/orders';
import { deepRedactFor } from '@/server/repositories/roles-redaction';
import { OrderDetailPage } from '@/components/orders/detail/order-detail-page';

export const metadata: Metadata = { title: 'Shipment order' };
export const instant = false;

/**
 * Edit Shipment Order: the order wizard in free mode + right rail. Accepts the order id or code. The
 * order is read here, so the page holds the rules of `GET /api/orders/[id]`: the view right first, then
 * the fields the role may not see are emptied.
 */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePagePermission(ORDER_PERMISSIONS.view, `/orders/${id}`);
  const auth = await getAuthContext();
  const detail = auth ? await getOrderDetail(await getAppDb(), auth, decodeURIComponent(id)) : null;
  if (!auth || !detail) notFound();
  return <OrderDetailPage initial={deepRedactFor(auth, detail)} />;
}
