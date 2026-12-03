import type { Metadata } from 'next';
import { RulesPage } from '@/features/clock/rules-page';

export const metadata: Metadata = { title: 'Labor rules' };

export default function Page() {
  return <RulesPage />;
}
