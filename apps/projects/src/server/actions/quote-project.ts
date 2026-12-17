'use server';
import { z } from 'zod';
import { redirect } from 'next/navigation';
import { quoteProject } from '@/server/domain/quote-project';
import { runAction } from './_action';

const schema = z.object({ quote: z.uuid(), revision: z.string().regex(/^[a-f0-9]{64}$/) });
export async function confirmQuoteProject(form: FormData) {
  const quote = String(form.get('quote'));
  const result = await runAction(
    schema,
    { quote, revision: form.get('revision') },
    (data, ctx) => quoteProject(ctx, data.quote, data.revision),
    { permission: 'project:create' },
  );
  if (result.ok && result.data.key) redirect('/p/' + encodeURIComponent(result.data.key));
  redirect(z.uuid().safeParse(quote).success ? '/projects/from-quote/' + quote + '?changed=1' : '/projects');
}
