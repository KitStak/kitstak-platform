import { Eye } from 'lucide-react';
import { notFound } from 'next/navigation';
import { Page } from '@/components/layout/page';
import { PageBlocked } from '@/features/access/page-blocked';
import type { ProgramListDTO } from '@/lib/program-types';
import { routes } from '@/lib/routes';
import type { ClientDTO } from '@/lib/types';
import {
  getProgramsAvailability,
  getSettings,
  listClients,
  listTrackedPrograms,
  todayInZone,
} from '@/server/domain';
import { pulsePage } from '@/server/page';
import { ProgramsMonthPicker, ProgramsView } from './programs-view';

const MONTH_RE = /^\d{4}-\d{2}$/;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/** A read that failed leaves the client to load it again (and show the retry state if that fails too). */
async function soft<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch {
    return undefined;
  }
}

/**
 * Programs (docs/programs/PULSE_PROGRAMS_SPEC.md 7.2): every program Pulse tracks with this
 * month's numbers, plan, forecast and health, and the programs in Projects not tracked yet.
 * Hidden where the program tracker is not available.
 */
export async function ProgramsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const asked = first(query.month);
  const month = MONTH_RE.test(asked) ? asked : '';
  const page = await pulsePage(routes.programs({ month: month || undefined }), 'programs');
  if (page.blocked) return <PageBlocked title="Programs" role={page.access.role} />;
  const availability = await soft(getProgramsAvailability(page.ctx));
  if (availability && !availability.available) notFound();
  const [list, settings] = await Promise.all([
    soft<ProgramListDTO>(listTrackedPrograms(page.ctx, { month: month || null })),
    soft(getSettings(page.ctx)),
  ]);
  const currentMonth = todayInZone(settings?.timezone ?? 'UTC').slice(0, 7);
  // The client picker of "Track in Pulse" is only needed when a program has no matched client.
  const needsClients = Boolean(list?.canTrack && list.notTracked.some((program) => !program.matchedClient));
  const clients = needsClients ? await soft<ClientDTO[]>(listClients(page.ctx, {})) : undefined;
  return (
    <Page
      title="Programs"
      width="full"
      actions={
        list && list.programs.length === 0 && list.notTracked.length === 0 ? undefined : (
          <ProgramsMonthPicker currentMonth={currentMonth} />
        )
      }
    >
      <div className="flex flex-col gap-4">
        {availability?.readOnly ? <ProgramsViewOnlyNote /> : null}
        <ProgramsView
          initialList={list}
          initialMonth={month}
          currentMonth={currentMonth}
          clients={clients ?? []}
        />
      </div>
    </Page>
  );
}

/** Projects is view only (CR-4): the tracker still shows, with no Track in Pulse or Sync now. */
function ProgramsViewOnlyNote() {
  return (
    <p
      className="flex items-start gap-2 rounded-xl border border-border-subtle bg-panel px-4 py-3 text-sm text-fg-secondary"
      data-testid="programs-view-only"
    >
      <Eye aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
      <span>
        Projects is view only on your plan right now. Your programs and what already came in from Projects
        still show here. Nothing new syncs and no program can be tracked until Projects is active again.
      </span>
    </p>
  );
}
