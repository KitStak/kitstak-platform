'use client';
/**
 * The photo or PDF of a paper bill (SPEC 6 `/bills/new`: "Drop a photo or PDF of the bill on the
 * left"). Drop files, pick them, or take a photo on a phone. Files go to `POST /api/v1/attachments`
 * and open through `GET /api/v1/attachments/[id]`, where access is checked on every read.
 */
import { useRef, useState, type DragEvent } from 'react';
import { Camera, FileText, ImageUp, Trash2 } from 'lucide-react';
import { Button, IconButton, toast } from '@/components/ui';
import { removeBillFileAction } from '@/server/actions/bills';
import type { AttachmentRow } from '@/server/domain/attachments';

export const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/heic,application/pdf';
export const MAX_BYTES = 10 * 1024 * 1024;

export function sizeWords(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function BillFiles({
  billId,
  files,
  onChange,
  canChange,
}: {
  readonly billId: string | null;
  readonly files: readonly AttachmentRow[];
  /** Leave out on a read only view (a server page cannot pass a function). */
  readonly onChange?: (files: readonly AttachmentRow[]) => void;
  readonly canChange: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(
    files.find((file) => file.contentType.startsWith('image/'))?.id ?? null,
  );

  const upload = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setBusy(true);
    const added: AttachmentRow[] = [];
    try {
      for (const file of Array.from(list).slice(0, 10)) {
        if (file.size > MAX_BYTES) {
          toast.error(`${file.name} is larger than 10 MB.`);
          continue;
        }
        const form = new FormData();
        form.append('file', file);
        if (billId) form.append('billId', billId);
        const response = await fetch('/api/v1/attachments', {
          method: 'POST',
          body: form,
          credentials: 'same-origin',
        });
        const body = (await response.json().catch(() => null)) as {
          data?: AttachmentRow;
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
      const next = [...added, ...files];
      onChange?.(next);
      const image = added.find((file) => file.contentType.startsWith('image/'));
      if (image) setPreview(image.id);
      toast.success(added.length === 1 ? 'File added' : `${added.length} files added`);
    }
  };

  const remove = async (file: AttachmentRow) => {
    const result = await removeBillFileAction({ id: file.id });
    if (!result.ok) return void toast.error(result.error.message);
    onChange?.(files.filter((row) => row.id !== file.id));
    if (preview === file.id) setPreview(null);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    if (canChange) void upload(event.dataTransfer.files);
  };

  const shown = files.find((file) => file.id === preview) ?? null;

  return (
    <div className="flex flex-col gap-3" data-testid="bill-files">
      {shown ? (
        <a
          href={shown.url}
          target="_blank"
          rel="noreferrer"
          className="block overflow-hidden rounded-lg border border-border-subtle bg-muted focus-visible:outline-2 focus-visible:outline-focus"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- the file streams from an access checked route, not a static asset */}
          <img
            src={shown.url}
            alt={`The bill: ${shown.name}`}
            className="max-h-[560px] w-full object-contain"
          />
        </a>
      ) : null}
      {canChange ? (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${over ? 'border-primary bg-selected' : 'border-border-strong bg-panel'}`}
          data-testid="bill-drop"
        >
          <ImageUp aria-hidden className="size-6 text-fg-muted" />
          <p className="text-sm text-fg">
            {busy ? 'Adding the file' : 'Drop a photo or PDF of the bill here'}
          </p>
          <p className="text-xs text-fg-muted">
            JPG, PNG, HEIC or PDF, up to 10 MB. Your approver sees it next to the numbers.
          </p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              leadingIcon={<FileText aria-hidden />}
              onClick={() => picker.current?.click()}
              loading={busy}
              data-testid="bill-file-pick"
            >
              Choose a file
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              leadingIcon={<Camera aria-hidden />}
              onClick={() => camera.current?.click()}
              disabled={busy}
              className="sm:hidden"
            >
              Take a photo
            </Button>
          </div>
          <input
            ref={picker}
            type="file"
            accept={ACCEPT}
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => void upload(event.target.files).then(() => (event.target.value = ''))}
            data-testid="bill-file-input"
          />
          <input
            ref={camera}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => void upload(event.target.files).then(() => (event.target.value = ''))}
          />
        </div>
      ) : files.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border-strong px-4 py-6 text-center text-sm text-fg-secondary">
          No photo or PDF of this bill was added.
        </p>
      ) : null}
      {files.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              {file.contentType.startsWith('image/') ? (
                <button
                  type="button"
                  onClick={() => setPreview(file.id)}
                  className="min-w-0 flex-1 truncate text-left text-fg hover:underline"
                  aria-pressed={preview === file.id}
                >
                  {file.name}
                </button>
              ) : (
                <a
                  href={file.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 flex-1 truncate text-fg underline"
                >
                  {file.name}
                </a>
              )}
              <span className="shrink-0 text-xs text-fg-muted tabular-nums">{sizeWords(file.sizeBytes)}</span>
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
      ) : null}
    </div>
  );
}
