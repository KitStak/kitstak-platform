'use client';
/** Accept or turn down, on the public estimate page. Posts to the token's answer route; no login. */
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function EstimateAnswer({ token, number }: { readonly token: string; readonly number: string }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'accepted' | 'declined' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const answer = async (decision: 'accepted' | 'declined') => {
    setProblem(null);
    if (decision === 'accepted' && name.trim() === '') return setProblem('Type your name to accept.');
    setBusy(decision);
    try {
      const response = await fetch(`/api/v1/public/estimates/${encodeURIComponent(token)}/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, name: name.trim(), note: note.trim() || null }),
      });
      const body = (await response.json().catch(() => null)) as { error?: { message: string } } | null;
      if (!response.ok) return setProblem(body?.error?.message ?? 'That did not go through. Try again.');
      router.refresh();
    } catch {
      setProblem('That did not go through. Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  };

  const field =
    'mt-1 w-full rounded-md border border-border-input bg-panel px-3 py-2 text-sm text-fg focus-visible:outline-2 focus-visible:outline-focus';
  return (
    <section
      className="mt-6 rounded-lg border border-border-subtle bg-muted p-4"
      aria-labelledby="estimate-answer-title"
      data-testid="estimate-answer"
    >
      <h2 id="estimate-answer-title" className="text-base font-semibold text-fg">
        Is {number} good to go?
      </h2>
      <p className="mt-1 text-sm text-fg-secondary">
        Accepting tells the company to go ahead. You get an invoice later, not now.
      </p>
      <label className="mt-3 block text-sm font-medium text-fg">
        Your name
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={field}
          autoComplete="name"
          maxLength={200}
          data-testid="estimate-answer-name"
        />
      </label>
      <label className="mt-3 block text-sm font-medium text-fg">
        A note for the company (optional)
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={`${field} min-h-20`}
          maxLength={2000}
        />
      </label>
      {problem ? (
        <p role="alert" className="mt-3 text-sm text-danger-text">
          {problem}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void answer('accepted')}
          disabled={busy !== null}
          className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-fg hover:opacity-90 focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60"
          data-testid="estimate-accept"
        >
          {busy === 'accepted' ? 'Accepting' : 'Accept the estimate'}
        </button>
        <button
          type="button"
          onClick={() => void answer('declined')}
          disabled={busy !== null}
          className="inline-flex h-9 items-center rounded-md border border-border-input bg-panel px-4 text-sm font-medium text-fg hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60"
          data-testid="estimate-decline"
        >
          {busy === 'declined' ? 'Sending' : 'Turn it down'}
        </button>
      </div>
    </section>
  );
}
