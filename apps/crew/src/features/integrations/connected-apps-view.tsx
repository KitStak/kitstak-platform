'use client';
/**
 * Connected apps (docs/crew/SPEC.md 8.1): each app's state with Sync now, the site map and the
 * person to WMS user link. Every control saves on its own and shows what happened.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleCheck, CircleDashed, CircleOff, Eye, RefreshCw } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Badge, Button, Select, toast } from '@/components/ui';
import { formatWhen } from '@/lib/dates';
import { routes } from '@/lib/routes';
import { useRun } from '@/features/people/bits';
import { linkPersonToWmsAction, linkSiteAction, syncNowAction } from '@/server/actions/integrations';
import type {
  ConnectedAppDTO,
  LinkOptionDTO,
  PersonLinkDTO,
  SiteLinkDTO,
} from '@/server/integrations/connected-apps';

const NONE = '__none';

const APP_WORDS: Readonly<Record<ConnectedAppDTO['app'], { readonly name: string; readonly gives: string }>> =
  {
    pulse: {
      name: 'KitStak Pulse',
      gives:
        'Sites, labor classes, job paces and loaded rates for the plan. Approved weeks go to Pulse as paid hours.',
    },
    projects: {
      name: 'KitStak Projects',
      gives: 'Planned kit builds become plan rows, so you see the people each build needs.',
    },
    wms: {
      name: 'KitStak WMS',
      gives:
        'Work orders, receiving and ship days become plan rows. People are matched to WMS users by email.',
    },
    crm: {
      name: 'KitStak CRM',
      gives: 'Won deals show as work coming, so you can see a busy month before it starts.',
    },
  };

/** A sync older than this runs again as the page opens (SPEC 8.1), so the page reloads once to show it. */
const STALE_MS = 10 * 60 * 1000;
/** How long to wait for that sync before reloading the times. */
const RELOAD_AFTER_MS = 5000;

function StateBadge({ app }: { readonly app: Pick<ConnectedAppDTO, 'state'> }) {
  if (app.state === 'connected')
    return (
      <Badge tone="success" icon={<CircleCheck aria-hidden className="size-3.5" />}>
        Connected
      </Badge>
    );
  if (app.state === 'view_only')
    return (
      <Badge tone="neutral" icon={<Eye aria-hidden className="size-3.5" />}>
        View only
      </Badge>
    );
  if (app.state === 'not_set_up')
    return (
      <Badge tone="warning" icon={<CircleDashed aria-hidden className="size-3.5" />}>
        On your plan, not set up yet
      </Badge>
    );
  return (
    <Badge tone="neutral" icon={<CircleOff aria-hidden className="size-3.5" />}>
      Not on your plan
    </Badge>
  );
}

export function AppsPanel({
  apps,
  ledger,
}: {
  readonly apps: readonly ConnectedAppDTO[];
  readonly ledger: ConnectedAppDTO['state'];
}) {
  const { run, pending } = useRun();
  const router = useRouter();
  // The page starts a sync of stale apps after it is sent: show the new times once that has had a moment.
  const [stale] = useState(() =>
    apps.some(
      (app) =>
        app.state === 'connected' &&
        !app.syncing &&
        (!app.lastOkAt || Date.now() - new Date(app.lastOkAt).getTime() > STALE_MS),
    ),
  );
  useEffect(() => {
    if (!stale) return;
    const timer = window.setTimeout(() => router.refresh(), RELOAD_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [stale, router]);
  const sync = async (app: ConnectedAppDTO['app'] | 'all') => {
    const results = await run(`sync-${app}`, () => syncNowAction({ app }), { failure: "Couldn't sync" });
    if (!results) return;
    for (const result of results) {
      if (result.status === 'failed') toast.error("Couldn't finish the sync", result.message);
      else toast.success(result.message);
    }
  };
  const anyConnected = apps.some((app) => app.state === 'connected');
  return (
    <Panel
      title="Apps in this workspace"
      action={
        anyConnected ? (
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<RefreshCw aria-hidden />}
            loading={pending === 'sync-all'}
            onClick={() => void sync('all')}
            data-testid="sync-all"
          >
            Sync all now
          </Button>
        ) : null
      }
    >
      <ul className="flex flex-col divide-y divide-border-subtle" data-testid="connected-apps">
        {apps.map((app) => (
          <li
            key={app.app}
            className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
            data-testid={`app-${app.app}`}
          >
            <div className="flex min-w-0 max-w-[64ch] flex-col gap-1 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-semibold text-fg">
                {APP_WORDS[app.app].name} <StateBadge app={app} />
              </p>
              <p className="text-fg-secondary">{APP_WORDS[app.app].gives}</p>
              {app.state === 'connected' ? (
                <p className="text-fg-muted">
                  {app.syncing
                    ? 'Syncing now.'
                    : app.lastOkAt
                      ? `Last synced ${formatWhen(app.lastOkAt)}. It runs by itself every 10 minutes while Crew is in use.`
                      : 'Not synced yet.'}
                </p>
              ) : null}
              {app.state === 'view_only' ? (
                <p className="text-fg-muted" data-testid={`view-only-${app.app}`}>
                  {APP_WORDS[app.app].name} is view only on your plan right now. What it already sent stays in
                  Crew, and its links still show. Nothing new syncs and no link can change until it is active
                  again.
                </p>
              ) : null}
              {app.state === 'connected' && app.lastStatus === 'failed' && app.lastError ? (
                <p className="text-danger-text">{app.lastError}</p>
              ) : null}
            </div>
            {app.state === 'connected' ? (
              <Button
                size="sm"
                variant="secondary"
                loading={pending === `sync-${app.app}`}
                onClick={() => void sync(app.app)}
                data-testid={`sync-${app.app}`}
              >
                Sync now
              </Button>
            ) : null}
          </li>
        ))}
        <li
          className="flex flex-wrap items-start justify-between gap-3 py-3 last:pb-0"
          data-testid="app-ledger"
        >
          <div className="flex min-w-0 max-w-[64ch] flex-col gap-1 text-sm">
            <p className="flex flex-wrap items-center gap-2 font-semibold text-fg">
              KitStak Ledger <StateBadge app={{ state: ledger }} />
            </p>
            <p className="text-fg-secondary">
              Ledger reads approved temp agency hours from Crew, so an agency bill is checked against the
              hours you approved. Crew reads nothing from Ledger.
            </p>
            {ledger === 'connected' ? (
              <p className="text-fg-muted">
                Nothing to sync: Ledger reads the approved weeks each time a bill is opened.
              </p>
            ) : null}
          </div>
        </li>
      </ul>
    </Panel>
  );
}

function withNone(options: readonly LinkOptionDTO[]): LinkOptionDTO[] {
  return [{ value: NONE, label: 'Not linked' }, ...options];
}

export function SiteLinksPanel({
  sites,
  pulseSites,
  wmsWarehouses,
  pulseReadOnly = false,
  wmsReadOnly = false,
}: {
  readonly sites: readonly SiteLinkDTO[];
  readonly pulseSites: readonly LinkOptionDTO[] | null;
  readonly wmsWarehouses: readonly LinkOptionDTO[] | null;
  /** The app is view only: its links show and cannot change. */
  readonly pulseReadOnly?: boolean;
  readonly wmsReadOnly?: boolean;
}) {
  const { run, pending } = useRun();
  const [links, setLinks] = useState(sites);
  const save = async (
    site: SiteLinkDTO,
    patch: Partial<Pick<SiteLinkDTO, 'pulseSiteId' | 'wmsWarehouseId'>>,
  ) => {
    const next = { ...site, ...patch };
    const done = await run(
      `site-${site.siteId}`,
      () =>
        linkSiteAction({
          siteId: site.siteId,
          pulseSiteId: next.pulseSiteId,
          wmsWarehouseId: next.wmsWarehouseId,
        }),
      { success: `${site.name} link saved`, failure: "Couldn't save the link" },
    );
    if (done) setLinks((current) => current.map((item) => (item.siteId === site.siteId ? next : item)));
  };
  return (
    <Panel title="Site links">
      <p className="mb-3 max-w-[64ch] text-sm text-fg-secondary">
        Each Crew site matches one Pulse site and one WMS warehouse. Sync links them by warehouse and code.
        Change a link here if it picked the wrong one.
      </p>
      {links.length === 0 ? (
        <p className="text-sm text-fg-muted" data-testid="site-links-empty">
          No Crew sites yet, so there is nothing to link.{' '}
          <Link href={routes.settings()} className="text-fg-link hover:underline">
            Add a site
          </Link>
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm" data-testid="site-links">
            <thead>
              <tr className="text-left text-xs text-fg-muted">
                <th className="py-1 pr-3 font-medium">Crew site</th>
                {pulseSites ? <th className="py-1 pr-3 font-medium">Pulse site</th> : null}
                {wmsWarehouses ? <th className="py-1 font-medium">WMS warehouse</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {links.map((site) => (
                <tr key={site.siteId}>
                  <td className="py-2 pr-3 text-fg">
                    {site.name} <span className="text-fg-muted">({site.code})</span>
                  </td>
                  {pulseSites ? (
                    <td className="py-2 pr-3">
                      <Select
                        size="sm"
                        aria-label={`Pulse site for ${site.name}`}
                        value={site.pulseSiteId ?? NONE}
                        options={withNone(pulseSites)}
                        disabled={pulseReadOnly || pending === `site-${site.siteId}`}
                        onValueChange={(value) =>
                          void save(site, { pulseSiteId: value === NONE ? null : value })
                        }
                      />
                    </td>
                  ) : null}
                  {wmsWarehouses ? (
                    <td className="py-2">
                      <Select
                        size="sm"
                        aria-label={`WMS warehouse for ${site.name}`}
                        value={site.wmsWarehouseId ?? NONE}
                        options={withNone(wmsWarehouses)}
                        disabled={wmsReadOnly || pending === `site-${site.siteId}`}
                        onValueChange={(value) =>
                          void save(site, { wmsWarehouseId: value === NONE ? null : value })
                        }
                      />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export function PeopleLinksPanel({
  people,
  wmsUsers,
  readOnly = false,
}: {
  readonly people: readonly PersonLinkDTO[];
  readonly wmsUsers: readonly LinkOptionDTO[];
  /** WMS is view only: the links show and cannot change. */
  readonly readOnly?: boolean;
}) {
  const { run, pending } = useRun();
  const [links, setLinks] = useState(people);
  const [showAll, setShowAll] = useState(false);
  const unlinked = links.filter((person) => !person.wmsUserId).length;
  const shown = showAll ? links : links.filter((person) => !person.wmsUserId);
  const save = async (person: PersonLinkDTO, wmsUserId: string | null) => {
    const done = await run(
      `person-${person.personId}`,
      () => linkPersonToWmsAction({ personId: person.personId, wmsUserId }),
      {
        success: `${person.name} link saved`,
        failure: "Couldn't save the link",
      },
    );
    if (done)
      setLinks((current) =>
        current.map((item) => (item.personId === person.personId ? { ...item, wmsUserId } : item)),
      );
  };
  return (
    <Panel
      title="People in WMS"
      action={
        <Button size="sm" variant="ghost" onClick={() => setShowAll((value) => !value)}>
          {showAll ? 'Show only people not linked' : 'Show everyone'}
        </Button>
      }
    >
      <p className="mb-3 max-w-[64ch] text-sm text-fg-secondary">
        WMS Labor Analytics shows Crew names for linked people. Sync links people whose email matches a WMS
        user.{' '}
        {unlinked === 0
          ? 'Everyone is linked.'
          : `${unlinked} ${unlinked === 1 ? 'person is' : 'people are'} not linked yet.`}
      </p>
      {shown.length === 0 ? null : (
        <ul className="flex flex-col divide-y divide-border-subtle" data-testid="people-links">
          {shown.map((person) => (
            <li key={person.personId} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span className="text-sm text-fg">
                {person.name}{' '}
                <span className="text-fg-muted">
                  #{person.number}
                  {person.email ? `, ${person.email}` : ''}
                </span>
              </span>
              <div className="w-72 max-w-full">
                <Select
                  size="sm"
                  aria-label={`WMS user for ${person.name}`}
                  value={person.wmsUserId ?? NONE}
                  options={withNone(wmsUsers)}
                  disabled={readOnly || pending === `person-${person.personId}`}
                  onValueChange={(value) => void save(person, value === NONE ? null : value)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
