import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PageSkeleton } from '@/components/layout/shell-skeleton';
import { ListingExceptionsPage } from '@/components/integrations/monitoring/monitoring-review-pages';

export const metadata: Metadata = { title: 'Product listing exceptions' };

export default function Page() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ListingExceptionsPage />
    </Suspense>
  );
}
