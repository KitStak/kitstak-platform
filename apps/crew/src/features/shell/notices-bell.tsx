'use client';
/** The top bar bell: the signed in user's own notices (schedule published or changed, request decisions). */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Bell } from 'lucide-react';
import { Button, CountBadge, IconButton, Popover, PopoverContent, PopoverTrigger } from '@/components/ui';
import { markNoticesReadAction } from '@/server/actions/schedule';
import type { NoticeDto } from '@/server/domain/notices';
import { apiGet } from '@/lib/api-client';
import { formatWhen } from '@/lib/dates';
import { routes } from '@/lib/routes';

export function NoticesBell({ unread }: { readonly unread: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NoticeDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    try {
      const data = await apiGet<{ items: NoticeDto[]; unread: number }>('/api/v1/notifications');
      setItems(data.items);
    } catch {
      setFailed(true);
    }
  };
  const readAll = async () => {
    const result = await markNoticesReadAction({});
    if (result.ok) {
      setItems((current) => current?.map((item) => ({ ...item, read: true })) ?? null);
      router.refresh();
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <PopoverTrigger asChild>
        <IconButton
          label={unread > 0 ? `Notices, ${unread} new` : 'Notices'}
          icon={<Bell aria-hidden />}
          data-testid="topbar-notifications"
          badge={unread > 0 ? <CountBadge count={unread} tone="critical" label="new notices" /> : undefined}
        />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
          <p className="text-sm font-semibold text-fg">Notices</p>
          {items?.some((item) => !item.read) ? (
            <Button size="xs" variant="ghost" onClick={() => void readAll()}>
              Mark all read
            </Button>
          ) : null}
        </div>
        <div className="max-h-96 overflow-y-auto">
          {failed ? (
            <p className="px-3 py-4 text-sm text-fg-muted">Notices did not load. Try again.</p>
          ) : items === null ? (
            <p className="px-3 py-4 text-sm text-fg-muted">Loading...</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-4 text-sm text-fg-muted">
              No notices yet. You get one when your schedule is published or a request is decided.
            </p>
          ) : (
            <ul className="divide-y divide-border-subtle" data-testid="notices-list">
              {items.map((item) => (
                <li key={item.id} className="px-3 py-2">
                  <p className="text-sm font-medium text-fg">
                    {item.read ? null : (
                      <span className="mr-1.5 inline-block size-2 rounded-full bg-primary" aria-label="New" />
                    )}
                    {item.title}
                  </p>
                  <p className="text-xs text-fg-secondary">{item.body}</p>
                  <p className="text-xs text-fg-muted">{formatWhen(item.createdAt)}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-t border-border-subtle px-3 py-2">
          <Link
            href={routes.me()}
            className="text-sm font-medium text-fg-link hover:underline"
            onClick={() => setOpen(false)}
          >
            Open My work
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
