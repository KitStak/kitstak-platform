'use client';
/** The filter above a bank account's lines (SPEC 6 "Filters: unmatched, matched, date"): dates and words live in the URL. */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download } from 'lucide-react';
import { Button, Field, Input, IsoDatePicker } from '@/components/ui';

export function LineFilter({
  accountId,
  view,
  from,
  to,
  q,
  canExport,
}: {
  readonly accountId: string;
  readonly view: string;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
  readonly canExport: boolean;
}) {
  const router = useRouter();
  const [start, setStart] = useState<string | null>(from ?? null);
  const [end, setEnd] = useState<string | null>(to ?? null);
  const [words, setWords] = useState(q ?? '');
  const [pending, run] = useTransition();
  const go = (next: { from: string | null; to: string | null; q: string }) => {
    const params = new URLSearchParams({ view });
    if (next.from) params.set('from', next.from);
    if (next.to) params.set('to', next.to);
    if (next.q.trim()) params.set('q', next.q.trim());
    run(() => router.push(`/bank/${encodeURIComponent(accountId)}?${params.toString()}`));
  };
  const filtered = Boolean(from || to || q);
  return (
    <form
      className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap"
      role="search"
      data-testid="bank-line-filter"
      onSubmit={(event) => {
        event.preventDefault();
        go({ from: start, to: end, q: words });
      }}
    >
      <Field label="From" className="min-w-0 sm:w-40">
        {({ inputId }) => <IsoDatePicker id={inputId} value={start} onChange={setStart} max={end} />}
      </Field>
      <Field label="To" className="min-w-0 sm:w-40">
        {({ inputId }) => <IsoDatePicker id={inputId} value={end} onChange={setEnd} min={start} />}
      </Field>
      <Field label="Words or check number" className="col-span-2 min-w-0 sm:flex-1 sm:max-w-72">
        {({ inputId }) => (
          <Input
            id={inputId}
            value={words}
            onChange={(event) => setWords(event.target.value)}
            placeholder="DEPOSIT, 1187"
          />
        )}
      </Field>
      <div className="col-span-2 flex flex-wrap items-center gap-2 sm:contents">
        <Button type="submit" variant="secondary" loading={pending}>
          Show
        </Button>
        {filtered ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setStart(null);
              setEnd(null);
              setWords('');
              go({ from: null, to: null, q: '' });
            }}
          >
            Clear
          </Button>
        ) : null}
        {canExport ? (
          <Link
            href={`/api/v1/reports/bank-lines-${accountId}.csv`}
            prefetch={false}
            className="ml-auto inline-flex h-8 items-center gap-1 px-2 text-sm text-fg-link hover:underline"
          >
            <Download aria-hidden className="size-4" />
            Download lines
          </Link>
        ) : null}
      </div>
    </form>
  );
}
