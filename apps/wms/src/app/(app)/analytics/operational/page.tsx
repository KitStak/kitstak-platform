import type { Metadata } from 'next';
import { AnalyticsLanding } from '@/components/analytics/analytics-landing';

export const metadata: Metadata = { title: 'Operational analytics' };

export default function Page() {
  return <AnalyticsLanding section="operational" />;
}
