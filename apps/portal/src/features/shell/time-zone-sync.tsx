'use client';

import { useEffect, useRef } from 'react';
import { browserTimeZone } from '@/lib/time-zone';
import { saveMissingTimeZoneAction } from '@/server/account-actions';

/**
 * Rendered only for an account with no time zone saved. Sends the browser's time zone once, so the
 * greeting ("Happy Monday") and dates follow the person's own day instead of UTC. The action
 * revalidates the layout, so the page shows the right day right after. Renders nothing.
 */
export function TimeZoneSync() {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const timeZone = browserTimeZone();
    if (!timeZone) return;
    saveMissingTimeZoneAction({ timeZone }).catch(() => {
      // Nothing to show: the page keeps UTC and the next visit tries again.
    });
  }, []);
  return null;
}
