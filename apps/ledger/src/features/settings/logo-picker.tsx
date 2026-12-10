'use client';
/** The invoice logo in Settings, General: pick a PNG or JPG, see it, or take it off. */
import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ImageIcon } from 'lucide-react';
import { Button, toast } from '@/components/ui';
import { removeLogoAction } from '@/server/actions/settings';

const MAX_LOGO_BYTES = 1024 * 1024;

export function LogoPicker({ url, canManage }: { readonly url: string | null; readonly canManage: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [pending, start] = useTransition();
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_LOGO_BYTES) {
      toast.error('A logo can be up to 1 MB. Save it smaller and try again.');
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('for', 'logo');
      const response = await fetch('/api/v1/attachments', {
        method: 'POST',
        body: form,
        credentials: 'same-origin',
      });
      const body = (await response.json().catch(() => null)) as {
        data?: { url: string };
        error?: { message: string };
      } | null;
      if (!response.ok || !body?.data) {
        toast.error(body?.error?.message ?? 'The logo did not upload. Try again.');
        return;
      }
      toast.success('Logo saved', 'It prints at the top of every invoice.');
      router.refresh();
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const remove = () =>
    start(async () => {
      const result = await removeLogoAction();
      if (!result.ok) {
        toast.error("Couldn't remove the logo", result.error.message);
        return;
      }
      toast.success('Logo removed');
      router.refresh();
    });
  return (
    <div className="flex flex-wrap items-center gap-4" data-testid="logo-picker">
      <div className="flex h-16 w-40 items-center justify-center overflow-hidden rounded-lg border border-border-subtle bg-sunken">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a private, signed in file; next/image would cache it publicly
          <img src={url} alt="Your invoice logo" className="max-h-14 max-w-36 object-contain" />
        ) : (
          <span className="flex items-center gap-1.5 text-xs text-fg-muted">
            <ImageIcon aria-hidden className="size-4" />
            No logo yet
          </span>
        )}
      </div>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg"
            className="sr-only"
            aria-label="Logo file"
            onChange={(event) => void upload(event.target.files?.[0])}
            data-testid="logo-file"
          />
          <Button variant="secondary" onClick={() => input.current?.click()} loading={busy}>
            {url ? 'Change logo' : 'Add a logo'}
          </Button>
          {url ? (
            <Button variant="ghost" onClick={remove} loading={pending}>
              Remove
            </Button>
          ) : null}
        </div>
      ) : null}
      <p className="w-full text-xs text-fg-muted">
        PNG or JPG, up to 1 MB. A wide logo on a white or clear background prints best.
      </p>
    </div>
  );
}
