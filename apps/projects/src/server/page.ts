/**
 * Page helper for server components: `const { ctx, context } = await pageContext('/my-work');`
 * Redirects to sign-in when signed out (returning to `returnTo`), and builds the DomainContext.
 */
import 'server-only';
import { notFound } from 'next/navigation';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError } from '@/server/errors';
import { requirePageContext, type ProjectsContext } from '@/server/session';

export async function pageContext(
  returnTo: string,
): Promise<{ ctx: DomainContext; context: ProjectsContext }> {
  const context = await requirePageContext(returnTo);
  return { ctx: toDomainContext(context), context };
}

/**
 * For `.catch()` on a page load. A record that is missing, or that the person cannot see at all,
 * answers 404 so its existence stays private. A record the person can see but whose page their role
 * does not include resolves to `null`, and the page shows `ForbiddenPage` (the 403 screen).
 */
export function deniedOrNotFound(error: unknown): null {
  if (isDomainError(error)) {
    if (error.code === 'FORBIDDEN') return null;
    if (error.code === 'NOT_FOUND') notFound();
  }
  throw error;
}
