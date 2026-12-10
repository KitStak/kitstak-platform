'use client';
/**
 * `/time/fixes` (docs/crew/SPEC.md 6.1): every open "Needs a fix" across sites and weeks. A missing
 * clock out or break end is fixed right here (the fix dialog, with a reason); anything else opens the
 * person's time card on that day.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowRight, CheckCircle2, TriangleAlert, Wrench } from 'lucide-react';
import { Teach } from '@/components/crew/teach';
import { ButtonLink } from '@/components/crew/button-link';
import { Badge, Button, Select, ToggleGroup } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { FixesDto, FixRow } from '@/server/domain/time-fixes';
import { formatDate } from '@/lib/dates';
import { routes } from '@/lib/routes';
import { FixDialog, type FixTarget } from './fix-dialog';

const WEEKDAY = (date: string) =>
  new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(
    new Date(`${date}T12:00:00Z`),
  );

function Row({ row, onFix }: { readonly row: FixRow; readonly onFix: (row: FixRow) => void }) {
  return (
    <li
      className={cn(
        'flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center',
        row.blocking ? '' : 'opacity-95',
      )}
      data-testid="fix-row"
    >
      <TriangleAlert
        aria-hidden
        className={cn('hidden size-5 shrink-0 sm:block', row.blocking ? 'text-warning-text' : 'text-icon')}
      />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium text-fg">{row.name}</span>
          <span className="text-xs text-fg-secondary">
            {row.number} · {row.siteName} · {WEEKDAY(row.workDate)} {formatDate(row.workDate)}
          </span>
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-1.5">
          {row.exceptions.map((entry) => (
            <Badge key={entry.code} tone={entry.blocking ? 'warning' : 'neutral'}>
              {entry.label}
            </Badge>
          ))}
          {row.lastPunch ? (
            <span className="text-xs text-fg-secondary">Last punch: {row.lastPunch}</span>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {row.quickFix ? (
          <Button
            size="sm"
            leadingIcon={<Wrench aria-hidden />}
            onClick={() => onFix(row)}
            data-testid="fix-quick"
          >
            {row.quickFix === 'out' ? 'Add clock out' : 'Add break end'}
          </Button>
        ) : null}
        <ButtonLink
          href={routes.timePerson(row.personId, row.workDate)}
          size="sm"
          variant="secondary"
          icon={<ArrowRight aria-hidden className="size-4" />}
        >
          Open time card
        </ButtonLink>
      </div>
    </li>
  );
}

export function FixesView({
  fixes,
  siteId,
  kind,
}: {
  readonly fixes: FixesDto;
  readonly siteId: string | null;
  readonly kind: 'blocking' | 'warning' | null;
}) {
  const router = useRouter();
  const [target, setTarget] = useState<FixTarget | null>(null);
  const go = (next: { site?: string | null; kind?: string | null }) => {
    const query = new URLSearchParams();
    const site = next.site === undefined ? siteId : next.site;
    const k = next.kind === undefined ? kind : next.kind;
    if (site) query.set('site', site);
    if (k) query.set('kind', k);
    router.push(`/time/fixes${query.size > 0 ? `?${query.toString()}` : ''}`);
  };
  const blocking = fixes.rows.filter((row) => row.blocking);
  const warnings = fixes.rows.filter((row) => !row.blocking);
  return (
    <div className="flex flex-col gap-4" data-testid="fixes">
      <div className="flex flex-wrap items-center gap-2">
        {fixes.sites.length > 1 ? (
          <div className="w-full sm:w-56">
            <Select
              aria-label="Site"
              value={siteId ?? 'all'}
              onValueChange={(value) => go({ site: value === 'all' ? null : value })}
              options={[
                { value: 'all', label: 'Every site' },
                ...fixes.sites.map((site) => ({ value: site.id, label: site.name })),
              ]}
            />
          </div>
        ) : null}
        <ToggleGroup
          label="Show"
          value={kind ?? 'all'}
          onValueChange={(value) => go({ kind: value === 'all' ? null : value })}
          options={[
            { value: 'all', label: `All (${fixes.rows.length})` },
            { value: 'blocking', label: 'Blocks approval' },
            { value: 'warning', label: 'Warnings' },
          ]}
        />
      </div>
      {fixes.rows.length === 0 ? (
        <Teach
          icon={CheckCircle2}
          title="Nothing needs a fix"
          why="Every time card in an open week adds up. When someone forgets to clock out or a tablet sends a punch out of order, it shows up here first, so payroll never pays a guess."
          points={[
            'Missing clock outs and break ends, fixed in one step',
            'Punches out of order and PINs that did not match',
            'Every fix keeps the original punch and a reason',
            'Approved weeks are locked and never show here',
          ]}
          actions={<ButtonLink href={routes.time()}>Open timesheets</ButtonLink>}
        />
      ) : (
        <>
          {blocking.length > 0 ? (
            <section className="rounded-xl border border-warning/45 bg-panel shadow-xs">
              <header className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                <h2 className="text-base font-semibold text-fg">Blocks approval</h2>
                <Badge tone="warning">{blocking.length}</Badge>
              </header>
              <p className="border-b border-border-subtle px-4 py-2 text-xs text-fg-secondary">
                A week cannot be approved until these are fixed. Oldest first.
              </p>
              <ul className="divide-y divide-border-subtle">
                {blocking.map((row) => (
                  <Row
                    key={`${row.personId}${row.workDate}`}
                    row={row}
                    onFix={(item) =>
                      setTarget({
                        personId: item.personId,
                        personName: item.name,
                        workDate: item.workDate,
                        action: 'add',
                        exception: item.quickFix === 'out' ? 'missing_out' : 'missing_break_end',
                      })
                    }
                  />
                ))}
              </ul>
            </section>
          ) : null}
          {warnings.length > 0 ? (
            <section className="rounded-xl border border-border-subtle bg-panel shadow-xs">
              <header className="flex items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
                <h2 className="text-base font-semibold text-fg">Worth a look</h2>
                <Badge>{warnings.length}</Badge>
              </header>
              <p className="border-b border-border-subtle px-4 py-2 text-xs text-fg-secondary">
                These do not block the week. The approver ticks OK as is, or fixes them.
              </p>
              <ul className="divide-y divide-border-subtle">
                {warnings.map((row) => (
                  <Row key={`${row.personId}${row.workDate}`} row={row} onFix={() => undefined} />
                ))}
              </ul>
            </section>
          ) : null}
          {fixes.truncated ? (
            <p className="text-xs text-fg-secondary">
              Showing the newest 300. Fix these and the rest show up.
            </p>
          ) : null}
          <p className="text-xs text-fg-secondary">
            Done fixing?{' '}
            <Link href={routes.time()} className="font-medium text-fg-link hover:underline">
              Approve the week on Time
            </Link>
          </p>
        </>
      )}
      {target ? <FixDialog target={target} areas={[]} onClose={() => setTarget(null)} /> : null}
    </div>
  );
}
