'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui';
import { clearSearchHistory } from '@/features/launcher/search-log';

/** "Clear search history", with one "Are you sure" step: it cannot be undone. */
export function ClearHistoryButton() {
  const router = useRouter();
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle');

  const clear = async () => {
    setStep('pending');
    const ok = await clearSearchHistory();
    if (!ok) {
      setStep('failed');
      return;
    }
    setStep('idle');
    router.refresh();
  };

  if (step === 'confirm' || step === 'pending') {
    return (
      <div className="flex flex-wrap items-center gap-2" data-testid="clear-history-confirm">
        <span className="text-sm text-fg-secondary">
          Delete your whole search history? This cannot be undone.
        </span>
        <Button
          variant="danger"
          size="lg"
          disabled={step === 'pending'}
          onClick={() => void clear()}
          data-testid="clear-history-yes"
        >
          {step === 'pending' ? 'Deleting…' : 'Delete'}
        </Button>
        <Button variant="secondary" size="lg" disabled={step === 'pending'} onClick={() => setStep('idle')}>
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" size="lg" onClick={() => setStep('confirm')} data-testid="clear-history">
        Clear search history
      </Button>
      {step === 'failed' ? (
        <span role="alert" className="text-sm text-danger-text">
          We could not clear it. Check your connection and try again.
        </span>
      ) : null}
    </div>
  );
}
