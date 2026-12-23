import { redirect } from 'next/navigation';
import { routes } from '@/lib/routes';

type Props = {
  readonly params: Promise<{ key: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** The old Schedule tab. Repeating builds now live on Production > Schedule. */
export default async function Page({ params, searchParams }: Props) {
  const key = decodeURIComponent((await params).key).toUpperCase();
  const isNew = (await searchParams).new === '1';
  redirect(`${routes.production(key, 'schedule')}${isNew ? '?new=1' : ''}`);
}
