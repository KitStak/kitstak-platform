'use client';
/**
 * Files on an invoice or an estimate (a signed work order, a delivery photo, a drawing). Each one can
 * go out with the email ("Send with the email"); the PDF always goes. Uploads reuse the bill files
 * route (`POST /api/v1/attachments`, `for=invoice` or `for=estimate`), and every read is access
 * checked there. An estimate's files move to the invoice it becomes.
 */
import { useRef, useState } from 'react';
import { FileText, Paperclip, Trash2 } from 'lucide-react';
import { Button, Checkbox, IconButton, toast } from '@/components/ui';
import { ACCEPT, MAX_BYTES, sizeWords } from '@/features/bills/bill-files';
import { removeInvoiceFileAction, setInvoiceFileSendAction } from '@/server/actions/invoices';
import type { InvoiceFileRow } from '@/server/domain/attachments';

export function InvoiceFiles({
  invoiceId,
  initial,
  canChange,
  documentKind = 'invoice',
}: {
  /** The invoice's id, or the estimate's when `documentKind` is `estimate`. */
  readonly invoiceId: string;
  readonly initial: readonly InvoiceFileRow[];
  readonly canChange: boolean;
  readonly documentKind?: 'invoice' | 'estimate';
}) {
  const [files, setFiles] = useState<readonly InvoiceFileRow[]>(initial);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const upload = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setBusy(true);
    const added: InvoiceFileRow[] = [];
    try {
      for (const file of Array.from(list).slice(0, 10)) {
        if (file.size > MAX_BYTES) {
          toast.error(`${file.name} is larger than 10 MB.`);
          continue;
        }
        const form = new FormData();
        form.append('file', file);
        form.append('for', documentKind);
        form.append(documentKind === 'estimate' ? 'estimateId' : 'invoiceId', invoiceId);
        const response = await fetch('/api/v1/attachments', {
          method: 'POST',
          body: form,
          credentials: 'same-origin',
        });
        const body = (await response.json().catch(() => null)) as {
          data?: InvoiceFileRow;
          error?: { message: string };
        } | null;
        if (!response.ok || !body?.data) {
          toast.error(body?.error?.message ?? `${file.name} did not upload. Try again.`);
          continue;
        }
        added.push(body.data);
      }
    } finally {
      setBusy(false);
    }
    if (added.length > 0) {
      setFiles((current) => [...current, ...added]);
      toast.success(
        added.length === 1
          ? 'File added. It goes with the next email.'
          : `${added.length} files added. They go with the next email.`,
      );
    }
  };

  const toggle = async (file: InvoiceFileRow, send: boolean) => {
    setFiles((current) => current.map((row) => (row.id === file.id ? { ...row, sendWithEmail: send } : row)));
    const result = await setInvoiceFileSendAction({ id: file.id, send });
    if (!result.ok) {
      setFiles((current) =>
        current.map((row) => (row.id === file.id ? { ...row, sendWithEmail: !send } : row)),
      );
      toast.error(result.error.message);
    }
  };

  const remove = async (file: InvoiceFileRow) => {
    const result = await removeInvoiceFileAction({ id: file.id });
    if (!result.ok) return void toast.error(result.error.message);
    setFiles((current) => current.filter((row) => row.id !== file.id));
  };

  return (
    <div className="flex flex-col gap-3" data-testid="invoice-files">
      {files.length === 0 ? (
        <p className="text-sm text-fg-secondary">
          No files yet. Add a signed work order or a photo, and it can go out with the email.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle">
          {files.map((file) => (
            <li
              key={file.id}
              className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
              data-testid="invoice-file"
            >
              <a
                href={file.url}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 flex-1 truncate text-fg underline"
              >
                {file.name}
              </a>
              <span className="shrink-0 text-xs text-fg-muted tabular-nums">{sizeWords(file.sizeBytes)}</span>
              <label className="flex shrink-0 items-center gap-1.5 text-xs text-fg-secondary">
                <Checkbox
                  checked={file.sendWithEmail}
                  disabled={!canChange}
                  onCheckedChange={(value) => void toggle(file, value === true)}
                  data-testid="invoice-file-send"
                />
                Send with the email
              </label>
              {canChange ? (
                <IconButton
                  label={`Remove ${file.name}`}
                  icon={<Trash2 aria-hidden />}
                  size="sm"
                  onClick={() => void remove(file)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canChange ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            leadingIcon={busy ? <FileText aria-hidden /> : <Paperclip aria-hidden />}
            onClick={() => picker.current?.click()}
            loading={busy}
            data-testid="invoice-file-pick"
          >
            Add a file
          </Button>
          <input
            ref={picker}
            type="file"
            accept={ACCEPT}
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => void upload(event.target.files).then(() => (event.target.value = ''))}
            data-testid="invoice-file-input"
          />
          <p className="mt-1 text-xs text-fg-muted">
            Photos or PDF, up to 10 MB each. All files in one email add up to 10 MB at most.
          </p>
        </div>
      ) : null}
    </div>
  );
}
