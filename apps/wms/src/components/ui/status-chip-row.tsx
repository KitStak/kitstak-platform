import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** Holds the height of a status chip row while its totals load, so the list does not jump. */
export function StatusChipsLoading() {
  return (
    <div
      role="status"
      aria-label="Loading status totals"
      data-testid="status-chips-loading"
      className="flex items-center gap-2 px-6 pt-3"
    >
      {['w-16', 'w-24', 'w-20'].map((width) => (
        <Skeleton key={width} className={`h-7 rounded-full ${width}`} />
      ))}
    </div>
  );
}

/** The totals did not load: say so and offer Retry, in the place of the chips. */
export function StatusChipsError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="flex h-10 items-center gap-2 px-6 pt-3 text-xs text-secondary" role="alert">
      <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-hidden />
      Status totals could not be loaded.
      <Button size="sm" variant="ghost" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
