import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { AppShell, LockedFrame } from '@/features/shell';
import { loadShell } from '@/features/shell/shell-frame';
import { getProjectDetail, listOrgPeople, resolveTaskKey } from '@/server/domain';
import { requireProgram } from '@/server/domain/programs';
import { isDomainError } from '@/server/errors';
import { requirePageContext } from '@/server/session';

/** Org people for the shell's people cache, stamped with when they were read (undefined on failure). */
async function loadPeople(ctx: Parameters<typeof listOrgPeople>[0]) {
  try {
    return { list: await listOrgPeople(ctx), loadedAt: Date.now() };
  } catch {
    return undefined;
  }
}

/** Signed-in frame: session + active org + entitlement gate, then the app shell. */
export default async function AppLayout({ children }: { readonly children: React.ReactNode }) {
  const path = (await headers()).get('x-ks-path') ?? '/';
  const context = await requirePageContext(path);
  const shell = await loadShell(context);
  // Not in the plan: the lock screen in the same quiet frame as the CRM and the WMS. No sidebar
  // and no "New task" button, because nothing can be opened or made in a locked app.
  if (shell.plan.lock) return <LockedFrame lock={shell.plan.lock} context={shell.shellContext} />;
  const { ctx, projects } = shell;
  // Org people ride along with the first HTML so names (goal owners, workload rows, assignees)
  // render on the server instead of a placeholder that swaps in on the client.
  const peoplePromise = loadPeople(ctx);
  // Unknown project or task URLs must answer a real 404. The (app) loading boundary starts
  // streaming (status 200) before the /p/[key] layout runs, so check here, before any Suspense.
  // The root not-found page renders this same shell around the message.
  const match = /^\/p\/([^/?#]+)(?:\/(\d+))?(?:[/?#]|$)/.exec(path);
  if (match) {
    const key = decodeURIComponent(match[1] ?? '').toUpperCase();
    /** `false` for "no such project or task" (or one this person cannot see), rethrows anything else. */
    const found = (error: unknown) => {
      if (isDomainError(error) && error.code === 'NOT_FOUND') return false;
      // The person can see the record but their role does not include this page: it exists, and
      // the page below shows the 403 screen.
      if (isDomainError(error) && error.code === 'FORBIDDEN') return true;
      throw error;
    };
    let exists = projects.some((project) => project.key.toUpperCase() === key);
    let programKey: string | null = null;
    if (!exists) {
      const detail = await getProjectDetail(ctx, { key }).catch((error: unknown) =>
        found(error) ? ('denied' as const) : null,
      );
      exists = detail !== null;
      if (detail !== null && detail !== 'denied' && detail.kind === 'program') programKey = detail.key;
    }
    if (!exists) notFound();
    // A program under /p/KEY goes to /programs/KEY before anything streams (docs/programs/SPEC.md 4.1).
    if (programKey) {
      const rest = path.replace(/^\/p\/[^/?#]+/, '');
      const tab = /^\/(board|list|table|calendar|timeline)(?:[/?#]|$)/.exec(rest);
      redirect(tab ? `/programs/${programKey}/builds/${tab[1]}` : `/programs/${programKey}${rest}`);
    }
    const number = match[2] ? Number(match[2]) : null;
    if (number !== null && !(await resolveTaskKey(ctx, key, number).then(() => true, found))) notFound();
  }
  // Program URLs (docs/programs/SPEC.md 4.1): /programs/KEY and /programs/KEY/NUMBER must be a
  // live program (a project key answers 404 here; /p/KEY redirects the other way).
  const programMatch = /^\/programs\/([^/?#]+)(?:\/(\d+))?(?:[/?#]|$)/.exec(path);
  const programKey = programMatch ? decodeURIComponent(programMatch[1] ?? '') : '';
  if (programMatch && programKey !== 'new' && programKey !== 'today') {
    const key = programKey.toUpperCase();
    const found = (error: unknown) => {
      if (isDomainError(error) && error.code === 'NOT_FOUND') return false;
      // The person can see the record but their role does not include this page: it exists, and
      // the page below shows the 403 screen.
      if (isDomainError(error) && error.code === 'FORBIDDEN') return true;
      throw error;
    };
    const exists = await requireProgram(ctx, key).then(() => true, found);
    if (!exists) notFound();
    const number = programMatch[2] ? Number(programMatch[2]) : null;
    if (number !== null && !(await resolveTaskKey(ctx, key, number).then(() => true, found))) notFound();
  }
  const people = await peoplePromise;
  return (
    <AppShell
      context={shell.shellContext}
      initialProjects={projects}
      initialSpaces={shell.spaces}
      initialUnread={shell.unread}
      initialPeople={people?.list}
      peopleLoadedAt={people?.loadedAt}
    >
      {children}
    </AppShell>
  );
}
