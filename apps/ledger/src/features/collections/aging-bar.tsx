/**
 * The aging bar (SPEC 6 Home and Collections): money owed to you split by age, oldest in the
 * strongest color. Every segment is also written out in the legend, so color is never the only cue.
 */
import { AGING_BUCKETS, AGING_BUCKET_LABELS, type AgingBucket } from '@/lib/calc/aging';
import { formatCents } from '@/lib/money';
import { cn } from '@/components/ui/cn';

export const BUCKET_SWATCH: Readonly<Record<AgingBucket, string>> = {
  current: 'bg-success',
  d1_30: 'bg-info',
  d31_60: 'bg-warning',
  d61_90: 'bg-warning-accent',
  over90: 'bg-danger',
};

export function bucketTitle(bucket: AgingBucket): string {
  return bucket === 'current' ? 'Not due yet' : `${AGING_BUCKET_LABELS[bucket]} days late`;
}

export function AgingBar({
  buckets,
  href,
}: {
  readonly buckets: Readonly<Record<AgingBucket, string>>;
  readonly href?: (bucket: AgingBucket) => string;
}) {
  const values = AGING_BUCKETS.map((bucket) => ({ bucket, cents: BigInt(buckets[bucket]) }));
  const total = values.reduce((sum, row) => sum + (row.cents > BigInt(0) ? row.cents : BigInt(0)), BigInt(0));
  return (
    <div className="flex flex-col gap-3" data-testid="aging-bar">
      <div
        className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={values.map((row) => `${bucketTitle(row.bucket)} ${formatCents(row.cents)}`).join(', ')}
      >
        {total > BigInt(0)
          ? values.map((row) =>
              row.cents > BigInt(0) ? (
                <span
                  key={row.bucket}
                  className={cn(
                    'h-full transition-[width] duration-500 motion-reduce:transition-none',
                    BUCKET_SWATCH[row.bucket],
                  )}
                  style={{ width: `${Number((row.cents * BigInt(10000)) / total) / 100}%` }}
                />
              ) : null,
            )
          : null}
      </div>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
        {values.map((row) => {
          const body = (
            <>
              <span className="flex items-center gap-1.5 text-xs text-fg-secondary">
                <span aria-hidden className={cn('size-2 rounded-full', BUCKET_SWATCH[row.bucket])} />
                {bucketTitle(row.bucket)}
              </span>
              <span className="block text-sm font-semibold text-fg tabular-nums">
                {formatCents(row.cents)}
              </span>
            </>
          );
          return (
            <li key={row.bucket}>
              {href ? (
                <a
                  href={href(row.bucket)}
                  className="block rounded-md p-1 -m-1 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {body}
                </a>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
