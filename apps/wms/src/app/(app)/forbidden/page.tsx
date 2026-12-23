import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ForbiddenFromUrl } from '@/components/layout/forbidden-from-url';

export const metadata: Metadata = { title: 'Access denied' };

/** For moves inside the app. A document request gets `(status)/access-denied` and its real 403. */
export default function ForbiddenPage() {
  return (
    <Suspense fallback={null}>
      <ForbiddenFromUrl />
    </Suspense>
  );
}
