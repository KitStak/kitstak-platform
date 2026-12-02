import type { Metadata } from 'next';
import { NewExpensePage } from '@/features/expenses/expense-page';

export const metadata: Metadata = { title: 'New expense' };

export default function Page() {
  return <NewExpensePage />;
}
