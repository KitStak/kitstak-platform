import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusWidget } from './focus-widget';

/** jsdom has no layout: a button counts as shown when the test says so. */
let shown: boolean;
let resize: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `
    <section data-widget-id="w1">
      <header tabindex="0"><button aria-label="Widget settings"></button></header>
    </section>
    <button id="elsewhere"></button>`;
  vi.spyOn(HTMLButtonElement.prototype, 'getClientRects').mockImplementation(
    () => (shown ? [{}] : []) as unknown as DOMRectList,
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private live = true;
      constructor(callback: () => void) {
        resize = () => this.live && callback();
      }
      observe() {}
      disconnect() {
        this.live = false;
      }
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const header = () => document.querySelector('header');
const button = () => document.querySelector('[aria-label="Widget settings"]');

describe('focusWidget', () => {
  it('focuses the settings button when the card shows it', () => {
    shown = true;
    expect(focusWidget('w1')).toBe(true);
    expect(document.activeElement).toBe(button());
  });

  it('waits on the header while the card is narrow, then moves to the button', () => {
    shown = false;
    expect(focusWidget('w1')).toBe(true);
    expect(document.activeElement).toBe(header());
    resize();
    expect(document.activeElement).toBe(header());
    shown = true;
    resize();
    expect(document.activeElement).toBe(button());
  });

  it('leaves focus alone once the person has moved on', () => {
    shown = false;
    focusWidget('w1');
    document.querySelector<HTMLElement>('#elsewhere')?.focus();
    shown = true;
    resize();
    expect(document.activeElement?.id).toBe('elsewhere');
  });

  it('stops waiting when the card stays narrow', () => {
    shown = false;
    focusWidget('w1');
    vi.advanceTimersByTime(1000);
    shown = true;
    resize();
    expect(document.activeElement).toBe(header());
  });

  it('reports that nothing took focus for a card that is gone', () => {
    expect(focusWidget('gone')).toBe(false);
    expect(focusWidget(null)).toBe(false);
  });
});
