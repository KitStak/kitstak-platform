import type { Metadata } from 'next';
import { VariantsTab } from '@/features/programs/variants/variants-tab';
import { programKitPicker, type ProgramKitPicker } from '@/server/domain/programs';
import { pageContext } from '@/server/page';

type Params = Promise<{ key: string }>;

export const metadata: Metadata = { title: 'Variants' };

/** Kits of the program's client for the Link kit picker. Never throws: no client or no kits means an empty list. */
async function kitPicker(
  ctx: Awaited<ReturnType<typeof pageContext>>['ctx'],
  key: string,
): Promise<ProgramKitPicker> {
  try {
    return await programKitPicker(ctx, key);
  } catch {
    return { client: null, items: [] };
  }
}

/** Variants tab (docs/programs/SPEC.md 5.11). Variants come from the program layout's provider. */
export default async function Page({ params }: { readonly params: Params }) {
  const { key } = await params;
  const programKey = decodeURIComponent(key).toUpperCase();
  const { ctx } = await pageContext(`/programs/${programKey}/variants`);
  const picker = await kitPicker(ctx, programKey);
  return <VariantsTab kitItems={picker.items} kitClient={picker.client} />;
}
