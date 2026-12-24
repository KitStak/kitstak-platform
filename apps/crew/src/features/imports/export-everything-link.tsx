'use client';

import { useState, type ReactNode } from 'react';
import { saveExport } from '@kitstak/export-archive/download';
import { toast } from '@/components/ui';

/**
 * "Export everything" as a link that downloads through `saveExport`: the ZIP is checked before it
 * is saved, and the person is told when it is not complete or did not arrive whole. Without
 * JavaScript it is still a plain link to the file.
 */
export function ExportEverythingLink({
  href,
  className,
  icon,
  children,
}: {
  readonly href: string;
  readonly className: string;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <a
      href={href}
      download
      className={className}
      aria-busy={busy}
      data-testid="export-everything"
      onClick={(event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        void saveExport(href, toast).finally(() => setBusy(false));
      }}
    >
      {icon}
      {busy ? 'Making your export' : children}
    </a>
  );
}
