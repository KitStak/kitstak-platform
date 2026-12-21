'use client';
import { useProduction } from '@/lib/hooks/use-programs';
import { useRef, useState, type ReactNode } from 'react';
import { Presentation, Printer, X } from 'lucide-react';
import { Button, cn } from '@/components/ui';
import { rangeQuery, type ProductionRange } from '@/lib/production-range';
import { date, Metrics, note, type Dashboard } from './overview-panels';
import { RangePicker } from './range-picker';

/** The overview with live data. The picked range is kept in the address so a link or reload keeps it. */
export function LiveProductionTab({ data }: { data: Dashboard }) {
  const [range, setRange] = useState<ProductionRange>(data.range);
  const production = useProduction(data, range);
  function change(next: ProductionRange) {
    setRange(next);
    window.history.replaceState(null, '', `${window.location.pathname}?${rangeQuery(next)}`);
  }
  return (
    <ProductionTab
      data={production.data ?? data}
      toolbar={<RangePicker value={range} today={data.today} onChange={change} />}
    />
  );
}

export function ProductionTab({ data, toolbar }: { data: Dashboard; toolbar?: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [presenting, setPresenting] = useState(false);
  function view(meeting: boolean) {
    return (
      <div
        data-production-report={meeting ? undefined : ''}
        className="production-view text-fg mx-auto w-full max-w-[1240px] px-4 py-4 sm:px-6 sm:py-5"
      >
        <header
          className={cn(
            'mb-4 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 print:flex',
            meeting ? 'flex' : 'hidden',
          )}
        >
          <h1 className="text-xl font-semibold tracking-tight">{data.key} · Production</h1>
          <span className={note}>{date(data.today)}</span>
        </header>
        <Metrics
          data={data}
          toolbar={meeting ? undefined : toolbar}
          actions={
            <div className="flex flex-wrap justify-end gap-1.5 print:hidden">
              <Button size="sm" variant="secondary" onClick={() => window.print()}>
                <Printer aria-hidden className="size-4" />
                <span className="max-sm:sr-only">Print report</span>
              </Button>
              <Button
                size="sm"
                variant={meeting ? 'secondary' : 'primary'}
                onClick={() => {
                  if (meeting) {
                    dialog.current?.close();
                    return;
                  }
                  setPresenting(true);
                  dialog.current?.showModal();
                }}
              >
                {meeting ? (
                  <X aria-hidden className="size-4" />
                ) : (
                  <Presentation aria-hidden className="size-4" />
                )}
                {meeting ? 'Exit presentation' : 'Present'}
              </Button>
            </div>
          }
        />
      </div>
    );
  }
  return (
    <>
      <style>{`
        .production-view { --dash-data: var(--chart-1); }
        .production-shortages details[open] + table { display: table }
        @media print {
          @page { margin: 10mm }
          html, body { height: auto !important; overflow: visible !important; font-size: 11px; }
          body *:has([data-production-report]) { display: contents !important; }
          body *:not(:has([data-production-report])):not([data-production-report], [data-production-report] *) { display: none !important; }
          dialog::backdrop { display: none !important; }
          [data-production-report] { padding: 0; print-color-adjust: exact; color-scheme: light; }
          [data-production-report] section > header { padding-block: 6px; }
          [data-production-report] section { break-inside: avoid; }
          [data-production-report] tr { break-inside: avoid; }
        }
      `}</style>
      {view(false)}
      <dialog
        ref={dialog}
        onKeyDown={(event) => event.stopPropagation()}
        aria-label="Production presentation"
        onClose={() => setPresenting(false)}
        className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-auto overscroll-contain bg-app p-0 backdrop:bg-app"
      >
        {presenting && view(true)}
      </dialog>
    </>
  );
}
