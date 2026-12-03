import type { Metadata } from 'next';
import { PayrollExportPage } from '@/features/time/export-page';

export const metadata: Metadata = { title: 'Payroll export' };

export default function Page() {
  return <PayrollExportPage />;
}
