import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { ForbiddenScreen } from '@kitstak/ui/forbidden';
import { DocumentTitle } from '@/components/layout/document-title';

export const FORBIDDEN_METADATA: Metadata = { title: 'Access denied' };

/**
 * The 403 screen every KitStak app shows. Projects uses it when a person can see a project,
 * program or task but their role does not include the page they opened. Records the person cannot
 * see at all still answer 404 (`deniedOrNotFound` in `@/server/page`).
 */
export function ForbiddenPage({ what }: { readonly what: 'project' | 'program' | 'task' }) {
  return (
    <>
      <DocumentTitle title="Access denied · KitStak Projects" />
      <ForbiddenScreen
        testId="page-forbidden"
        title={`You don’t have access to this ${what}`}
        icon={<ShieldAlert aria-hidden />}
        actions={
          <Link
            href="/"
            className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            Go home
          </Link>
        }
      >
        Your role in this workspace does not include it. Ask a workspace admin if you need access.
      </ForbiddenScreen>
    </>
  );
}
