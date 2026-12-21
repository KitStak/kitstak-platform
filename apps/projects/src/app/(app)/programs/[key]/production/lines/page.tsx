import type { Metadata } from 'next';
import { LinesPage } from '@/features/programs/production/lines-page';
import { listLines } from '@/server/domain/programs/lines';
import { pageContext } from '@/server/page';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Production lines' };

export default async function Page({ params }: { readonly params: Promise<{ key: string }> }) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  const { ctx } = await pageContext(routes.production(key, 'lines'));
  return <LinesPage initial={await listLines(ctx, key)} />;
}
