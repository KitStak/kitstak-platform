/**
 * The parked deliveries of one app, for its Connected apps screen (OR-31). Read only: Retry and
 * Dismiss are in Portal, which checks the organization permission and records who did it.
 */

export interface ParkedDeliveryRow {
  readonly id: string;
  readonly kind: string;
  readonly attempts: number;
  readonly reason: string;
  readonly since: string;
}

const APP_NAMES: Readonly<Record<string, string>> = {
  core: 'KitStak',
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  pm: 'Projects',
  pulse: 'Pulse',
  crew: 'Crew',
  ledger: 'Ledger',
};

/** `warehouse_bill.sent.v1` reads "Warehouse bill sent". `wms_feed.invalidated.v1` reads "Changes from WMS". */
export function deliveryLabel(kind: string): string {
  const feed = /^([a-z]+)_feed\.invalidated\.v\d+$/.exec(kind);
  if (feed) return `Changes from ${APP_NAMES[feed[1]!] ?? feed[1]}`;
  const [first = '', ...rest] = kind
    .replace(/\.v\d+$/, '')
    .split(/[._]+/)
    .filter(Boolean);
  const head = APP_NAMES[first] ?? first.charAt(0).toUpperCase() + first.slice(1);
  return [head, ...rest].join(' ') || 'A change from another app';
}

function reasonText(row: ParkedDeliveryRow): string {
  if (row.reason === 'handler_failed')
    return row.attempts === 1 ? 'Failed once' : `Failed ${row.attempts} times`;
  if (row.reason === 'invalid_contract') return 'Could not be read';
  return 'Could not be finished';
}

const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

/** Renders nothing when nothing is parked. `parked` is null when the list could not be read. */
export function ParkedDeliveries({
  app,
  parked,
  portalUrl,
}: {
  /** The app's name as people know it, for example "Crew". */
  readonly app: string;
  readonly parked: { readonly rows: readonly ParkedDeliveryRow[]; readonly more: boolean } | null;
  readonly portalUrl: string;
}) {
  if (parked && parked.rows.length === 0) return null;
  return (
    <section
      aria-labelledby="parked-deliveries-title"
      data-testid="parked-deliveries"
      className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-panel p-4"
    >
      <h2 id="parked-deliveries-title" className="text-base font-semibold text-fg">
        Updates that did not arrive
      </h2>
      {parked ? (
        <>
          <p className="text-sm text-fg-secondary">
            {app} could not take in these updates from your other apps and stopped trying. An owner or admin
            can retry or dismiss each one in Portal.
          </p>
          <ul className="divide-y divide-border-subtle">
            {parked.rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="text-fg">{deliveryLabel(row.kind)}</span>
                <span className="text-fg-muted">
                  {reasonText(row)} · {day.format(new Date(row.since))}
                </span>
              </li>
            ))}
          </ul>
          {parked.more ? (
            <p className="text-sm text-fg-muted">Only the oldest are listed here. Portal lists them all.</p>
          ) : null}
        </>
      ) : (
        <p role="alert" className="text-sm text-fg-secondary">
          The list could not be loaded. Portal has it too.
        </p>
      )}
      <a
        href={`${portalUrl}/settings/organization/deliveries`}
        className="self-start text-sm font-medium text-fg underline underline-offset-2"
      >
        Open App deliveries in Portal
      </a>
    </section>
  );
}
