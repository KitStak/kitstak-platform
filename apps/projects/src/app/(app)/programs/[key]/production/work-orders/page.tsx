import type { Metadata } from 'next';
import { WorkOrdersPage } from '@/features/programs/production/work-orders-page';
import { listWorkOrders } from '@/server/domain/programs/work-orders';
import { pageContext } from '@/server/page';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Work orders' };

export default async function Page({ params }: { readonly params: Promise<{ key: string }> }) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  const { ctx } = await pageContext(routes.production(key, 'work-orders'));
  return <WorkOrdersPage initial={await listWorkOrders(ctx, key)} />;
}
