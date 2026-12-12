/**
 * Real 404 for the program pages while the tracker is hidden (Projects locked, or its program
 * tables missing). The (app) layout calls this before any Suspense boundary: once the loading
 * boundary has started streaming, the status is already 200 (F-127). A view only Projects still
 * shows the pages, read only, so it is not a 404.
 */
import 'server-only';
import { getProgramsAvailability, type DomainContext } from '@/server/domain';
import { scoped } from '@/server/db/scope';

const PROGRAMS_PATH = /^\/programs(?:[/?#]|$)/;

/** True when `path` is `/programs` or `/programs/<key>` and the tracker is not shown here. */
export const programsRouteMissing = scoped(async function programsRouteMissing(
  ctx: DomainContext,
  path: string,
): Promise<boolean> {
  if (!PROGRAMS_PATH.test(path)) return false;
  try {
    return !(await getProgramsAvailability(ctx)).available;
  } catch {
    // A person without Pulse access, or a failed read: the page shows its own message.
    return false;
  }
});
