/** How long a card may take to grow back after the side panel closes (its width is animated). */
const GROW_BACK_MS = 1000;

const isShown = (element: HTMLElement | null | undefined): element is HTMLElement =>
  Boolean(element && element.getClientRects().length > 0);

/**
 * Focus a widget's settings button after its panel or dialog closes. A narrow card hides that
 * button, and the open panel makes every card narrower, so the button can still be hidden at that
 * moment. Focus then waits on the card's header and moves to the button once it shows, unless the
 * person has moved on. Returns false when nothing took focus.
 */
export function focusWidget(widgetId: string | null): boolean {
  if (!widgetId) return false;
  const card = document.querySelector<HTMLElement>(`[data-widget-id="${widgetId}"]`);
  if (!card) return false;
  const settings = () => card.querySelector<HTMLElement>('[aria-label="Widget settings"]');
  const button = settings();
  if (isShown(button)) {
    button.focus({ preventScroll: true });
    return document.activeElement === button;
  }
  const header = card.querySelector<HTMLElement>('header[tabindex]');
  if (!header) return false;
  header.focus({ preventScroll: true });
  if (document.activeElement !== header) return false;

  const observer = new ResizeObserver(() => {
    if (document.activeElement !== header) return stop();
    const shown = settings();
    if (!isShown(shown)) return;
    stop();
    shown.focus({ preventScroll: true });
  });
  const timer = window.setTimeout(() => stop(), GROW_BACK_MS);
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
  };
  observer.observe(card);
  return true;
}
