'use client';

import { useState, type ReactNode } from 'react';
import { FileArchive } from 'lucide-react';
import { saveExport } from '@kitstak/export-archive/download';
import { toast } from '@/components/ui';

/**
 * "Download everything" as a link that downloads through `saveExport`: the ZIP is checked before
 * it is saved, and the person is told when it is not complete or did not arrive whole. With no
 * `href` (a date range that ends before it starts) it does nothing.
 */
export function ExportEverythingLink({
  href,
  className,
  children,
}: {
  readonly href: string | undefined;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <a
      href={href}
      aria-disabled={!href}
      aria-busy={busy}
      download
      data-testid="export-everything"
      className={className}
      onClick={(event) => {
        event.preventDefault();
        if (busy || !href) return;
        setBusy(true);
        void saveExport(href, toast).finally(() => setBusy(false));
      }}
    >
      <FileArchive aria-hidden className="size-4" />
      {busy ? 'Making your export' : children}
    </a>
  );
}
