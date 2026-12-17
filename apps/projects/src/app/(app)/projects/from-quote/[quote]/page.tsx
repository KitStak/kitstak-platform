import Link from 'next/link';
import { z } from 'zod';
import { notFound } from 'next/navigation';
import { pageContext } from '@/server/page';
import { quoteProject } from '@/server/domain/quote-project';
import { confirmQuoteProject } from '@/server/actions/quote-project';
import { isDomainError } from '@/server/errors';

export default async function FromQuote({
  params,
  searchParams,
}: {
  params: Promise<{ quote: string }>;
  searchParams: Promise<{ changed?: string }>;
}) {
  const { quote } = await params;
  if (!z.uuid().safeParse(quote).success) notFound();
  const { ctx } = await pageContext('/projects/from-quote/' + quote);
  const source = await quoteProject(ctx, quote).catch((error) => {
    if (isDomainError(error)) return null;
    throw error;
  });
  return (
    <section className="mx-auto mt-8 max-w-xl space-y-5 rounded-xl border border-border-default bg-panel p-6">
      <Link href="/projects" className="text-sm underline">
        Projects
      </Link>
      <h1 className="text-2xl font-semibold">Approved CRM quote</h1>
      {!source ? (
        <p>This quote is unavailable. Check your workspace and access or export the quote in CRM.</p>
      ) : (
        <>
          <h2 className="text-lg font-medium">{source.title}</h2>
          <p>Customer · {source.customer}</p>
          {source.key ? (
            <Link href={'/p/' + encodeURIComponent(source.key)} className="underline">
              Open project
            </Link>
          ) : (
            <>
              <p>
                Start a private project in Planning with this customer and deal. Prices stay in CRM. No
                invoice or order will be created.
              </p>
              {(await searchParams).changed && (
                <p role="alert">
                  The project could not be created. Review the details and check your access.
                </p>
              )}
              <form action={confirmQuoteProject}>
                <input type="hidden" name="quote" value={quote} />
                <input type="hidden" name="revision" value={source.revision} />
                <button className="rounded-lg bg-primary px-4 py-2 text-white" type="submit">
                  Create private project
                </button>
              </form>
            </>
          )}
        </>
      )}
    </section>
  );
}
