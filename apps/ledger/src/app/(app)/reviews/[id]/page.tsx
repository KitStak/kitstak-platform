import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Page, Panel } from '@/components/layout/page';
import { ledgerPage } from '@/server/page';
import { workflowReviewDetail } from '@/server/domain/workflow-reviews';
import { routes } from '@/lib/routes';

export default async function ReviewPage({ params }: { readonly params: Promise<{ id: string }> }) {
  const page = await ledgerPage(routes.home());
  if (page.locked) return null;
  if (page.blocked) notFound();
  const detail = await workflowReviewDetail(page.ctx, (await params).id);
  if (!detail) notFound();
  if (!('links' in detail)) redirect(detail.redirect);
  return (
    <Page title={detail.title} subtitle={detail.summary}>
      <Panel title={'Reference ' + detail.reference}>
        <p className="mb-3">{detail.description}</p>
        {detail.links.length ? (
          <ul className="divide-y divide-border">
            {detail.links.map((link) => (
              <li key={link.href} className="py-2">
                <Link className="underline" href={link.href}>
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>No matching documents are visible.</p>
        )}
        <Link className="mt-4 inline-block underline" href={routes.home()}>
          Back to recent activity
        </Link>
      </Panel>
    </Page>
  );
}
