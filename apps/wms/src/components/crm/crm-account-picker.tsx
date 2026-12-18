'use client';

/**
 * A search over the organization's KitStak CRM accounts (F-68, F-29). Used by "Link to CRM" on a
 * client page and by "Start from a CRM account" when a new client is made, so a client that is
 * already in the CRM is picked instead of typed again.
 */
import * as React from 'react';
import { Input } from '@/components/ui/input';
import { useApiQuery } from '@/lib/query-client';
import { cn } from '@/lib/utils';
import type { CrmAccountRef, CrmAccountSearchDto } from '@/server/crm/accounts';

export function useCrmAccountSearch(query: string, enabled = true) {
  const q = query.trim();
  return useApiQuery<CrmAccountSearchDto>(
    ['crm-accounts', q],
    enabled ? `/api/crm/accounts${q ? `?q=${encodeURIComponent(q)}` : ''}` : null,
    { staleTime: 0, retry: false, refetchOnWindowFocus: true },
  );
}

/** One CRM account by id, for a new client opened from the CRM's "Add client" link (F-29). */
export function useCrmAccountById(itemId: string | null, enabled = true) {
  return useApiQuery<CrmAccountSearchDto>(
    ['crm-account', itemId ?? ''],
    enabled && itemId ? `/api/crm/accounts?id=${encodeURIComponent(itemId)}` : null,
    { staleTime: 0, retry: false, refetchOnWindowFocus: true },
  );
}

export function CrmAccountPicker({
  onPick,
  currentClientId,
  busyId,
  autoFocus,
}: {
  readonly onPick: (account: CrmAccountRef) => void;
  /** The client being linked: an account already linked to it is marked, not offered. */
  readonly currentClientId?: string | null;
  readonly busyId?: string | null;
  readonly autoFocus?: boolean;
}) {
  const [query, setQuery] = React.useState('');
  const search = useCrmAccountSearch(query);
  const accounts =
    search.isSuccess && !search.isFetching && search.data.data.available ? search.data.data.accounts : [];
  return (
    <div className="flex flex-col gap-2" data-testid="crm-account-picker">
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search CRM accounts"
        aria-label="Search CRM accounts"
        autoFocus={autoFocus}
      />
      {search.isError ? (
        <p role="alert">CRM accounts are unavailable.</p>
      ) : search.isPending || search.isFetching ? (
        <p className="text-sm text-secondary">Loading accounts…</p>
      ) : accounts.length === 0 ? (
        <p className="text-sm text-secondary">
          {query.trim() ? 'No account matches.' : 'No accounts in the CRM yet.'}
        </p>
      ) : (
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {accounts.map((account) => {
            const here = Boolean(currentClientId) && account.linkedClientId === currentClientId;
            const elsewhere = Boolean(account.linkedClientId) && !here;
            return (
              <li key={account.id}>
                <button
                  type="button"
                  disabled={here || busyId === account.id}
                  onClick={() => onPick(account)}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-left text-sm',
                    here ? 'cursor-default opacity-60' : 'hover:border-border-strong hover:bg-neutral-soft',
                  )}
                  data-testid="crm-account-option"
                >
                  <span className="truncate font-medium text-foreground">{account.name}</span>
                  <span className="shrink-0 text-xs text-secondary">
                    {here
                      ? 'Linked'
                      : elsewhere
                        ? 'Linked to another client'
                        : busyId === account.id
                          ? 'Linking…'
                          : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
