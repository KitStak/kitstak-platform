'use client';
import { useState } from 'react';
import { apiRequest } from '@/lib/api';
import { useOrgId } from '@/lib/hooks/org-context';

type Quote = { title: string; currency: string; totalCents: string } & (
  | { customerId: string; ledger: boolean }
  | { id: string; customer: string | null; approvedAt: string; priced: boolean; projectUrl: string | null }
);
export function DealQuote({ itemId }: { itemId: string }) {
  const orgId = useOrgId();
  const [quote, setQuote] = useState<Quote>(),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false),
    [estimate, setEstimate] = useState('');
  async function load(approve: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      const body =
        approve && quote && 'customerId' in quote
          ? {
              customerId: quote.customerId,
              title: quote.title,
              currency: quote.currency,
              totalCents: quote.totalCents,
              estimateNumber: estimate.trim(),
            }
          : undefined;
      setQuote(
        await apiRequest<Quote>(`/crm/items/${itemId}/quote`, { orgId, method: body ? 'POST' : 'GET', body }),
      );
    } catch {
      setFailed(true);
      setQuote(undefined);
    } finally {
      setBusy(false);
    }
  }
  const cents = quote?.totalCents.padStart(3, '0');
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-panel px-3 py-1 text-xs">
      {quote && cents ? (
        <>
          <strong>
            {quote.title}
            {'id' in quote && quote.customer ? ` · ${quote.customer}` : ''} · {quote.currency}{' '}
            {cents.slice(0, -2)}.{cents.slice(-2)}
          </strong>
          {'id' in quote ? (
            <>
              <span>Approved{quote.priced ? ' with Ledger estimate' : ''}</span>
              {quote.projectUrl && (
                <a className="underline" href={quote.projectUrl}>
                  Start project
                </a>
              )}
              <a
                className="underline"
                download={`quote-${quote.id}.json`}
                href={
                  'data:application/json;charset=utf-8,' +
                  encodeURIComponent(
                    JSON.stringify(quote, (key, value) => (key === 'projectUrl' ? undefined : value), 2),
                  )
                }
              >
                Export quote
              </a>
            </>
          ) : (
            <>
              {quote.ledger && (
                <input
                  aria-label="Accepted Ledger estimate number"
                  className="rounded border border-border-subtle px-2 py-1"
                  value={estimate}
                  onChange={(e) => setEstimate(e.target.value)}
                  placeholder="Estimate # (optional)"
                />
              )}
              <button type="button" disabled={busy} onClick={() => void load(true)}>
                Approve quote
              </button>
            </>
          )}
        </>
      ) : (
        <button disabled={busy} type="button" onClick={() => void load(false)}>
          Review quote
        </button>
      )}
      {failed && (
        <span role="alert">Check the linked account, deal value, currency and any accepted estimate.</span>
      )}
    </div>
  );
}
