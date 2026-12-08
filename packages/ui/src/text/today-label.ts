import * as React from 'react';

/**
 * The date line on every app's home page ("Tuesday, December 1"), read in the person's own time
 * zone (fix list F-69). Servers run in UTC, so a date formatted while the server renders is a day
 * ahead in the US evening. `useTodayLabel` returns null during server rendering and hydration, so the
 * date is only ever decided in the browser, by the saved zone or else the browser's own zone.
 */

const OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' };

/** "Tuesday, December 1" for `now` in `timeZone` (an IANA zone). No zone, or an unknown one: the runtime's zone. */
export function todayLabel(now: Date, timeZone?: string | null): string {
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('en-US', { ...OPTIONS, timeZone }).format(now);
    } catch {
      // An unknown zone falls through to the runtime's own zone.
    }
  }
  return new Intl.DateTimeFormat('en-US', OPTIONS).format(now);
}

const subscribe = (onChange: () => void) => {
  const id = setInterval(onChange, 60_000);
  return () => clearInterval(id);
};

/**
 * Today's date line by the viewer's clock (or `timeZone`, the zone saved on their account). Null
 * during server rendering and hydration: render nothing (or a placeholder) until then. It moves to
 * the next day at midnight without a reload.
 */
export function useTodayLabel(timeZone?: string | null): string | null {
  return React.useSyncExternalStore(
    subscribe,
    () => todayLabel(new Date(), timeZone),
    () => null,
  );
}
