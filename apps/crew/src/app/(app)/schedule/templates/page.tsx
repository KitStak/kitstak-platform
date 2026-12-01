import type { Metadata } from 'next';
import { TemplatesPage } from '@/features/schedule/templates-page';

export const metadata: Metadata = { title: 'Shift templates' };

export default function Page() {
  return <TemplatesPage />;
}
