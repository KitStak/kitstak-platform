import { ProductionNav } from '@/features/programs/production/production-nav';

/** The Production tab: its section links, then the section. */
export default async function ProductionLayout({
  children,
  params,
}: {
  readonly children: React.ReactNode;
  readonly params: Promise<{ key: string }>;
}) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  return (
    <>
      <ProductionNav programKey={key} sections={['overview', 'work-orders', 'schedule', 'lines']} />
      {children}
    </>
  );
}
