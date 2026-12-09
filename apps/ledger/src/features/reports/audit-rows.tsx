import Link from 'next/link';
import type { AuditRow } from '@/server/domain/report-reads';

/** `invoice.sent` reads "Invoice sent"; `credit_note.issued` reads "Credit note issued". */
export function verbWords(verb: string): string {
  const text = verb.replace(/[._]/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const KIND_WORDS: Readonly<Record<string, string>> = {
  user: '',
  system: 'Ledger',
  integration: 'Connected app',
  automation: 'Automatic',
  customer: 'Customer',
};

const HREF: Readonly<Record<string, (id: string) => string>> = {
  invoice: (id) => `/invoices/${id}`,
  credit_note: (id) => `/invoices/${id}`,
  bill: (id) => `/bills/${id}`,
  vendor_credit: (id) => `/bills/${id}`,
  expense: (id) => `/expenses/${id}`,
  payment: (id) => `/payments/${id}`,
  customer: (id) => `/customers/${id}`,
  vendor: (id) => `/vendors/${id}`,
  import_batch: (id) => `/import/${id}`,
};

const when = (at: string) =>
  new Date(at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

function Detail({ label, value }: { readonly label: string; readonly value: unknown }) {
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'object' && Object.keys(value as object).length === 0)
  )
    return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-fg-muted">{label}</dt>
      <dd className="mt-1 overflow-x-auto rounded-md bg-sunken p-2 font-mono text-xs break-words whitespace-pre-wrap text-fg-secondary">
        {JSON.stringify(value, null, 2)}
      </dd>
    </div>
  );
}

/** One line per change: when, who, what, and the record; the before, after and details open under it. */
export function AuditRows({ rows }: { readonly rows: readonly AuditRow[] }) {
  return (
    <ul className="divide-y divide-border-subtle" data-testid="audit-rows">
      {rows.map((row) => {
        const href = row.entityId ? HREF[row.entityType]?.(row.entityId) : undefined;
        const who = row.actor ?? (KIND_WORDS[row.actorKind] || 'Someone');
        const hasDetail =
          row.before !== null ||
          row.after !== null ||
          (row.meta !== null && typeof row.meta === 'object' && Object.keys(row.meta as object).length > 0);
        return (
          <li key={row.id} className="px-4 py-3" data-testid="audit-row" data-verb={row.verb}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p className="text-sm text-fg">
                <span className="font-medium">{verbWords(row.verb)}</span>
                <span className="text-fg-secondary"> by {who}</span>
                {href ? (
                  <>
                    {' '}
                    <Link href={href} className="text-fg underline-offset-2 hover:underline">
                      Open the record
                    </Link>
                  </>
                ) : null}
              </p>
              <time dateTime={row.at} className="text-xs text-fg-muted tabular-nums">
                {when(row.at)}
              </time>
            </div>
            {hasDetail ? (
              <details className="mt-2 group">
                <summary className="cursor-pointer text-xs text-fg-secondary hover:text-fg focus-visible:outline-2 focus-visible:outline-focus">
                  What changed
                </summary>
                <dl className="mt-2 grid gap-2 md:grid-cols-3">
                  <Detail label="Before" value={row.before} />
                  <Detail label="After" value={row.after} />
                  <Detail label="Details" value={row.meta} />
                </dl>
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
