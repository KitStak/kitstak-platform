import { describe, expect, it } from 'vitest';
import { focusOpensPanel, watchUserIntent } from './search-intent';

describe('watchUserIntent', () => {
  it('has not acted when the page only loaded', () => {
    const page = new EventTarget();
    const intent = watchUserIntent(page);
    expect(intent.acted()).toBe(false);
    expect(focusOpensPanel(intent)).toBe(false);
  });

  it('counts a pointer press, so a click into the box opens the list', () => {
    const page = new EventTarget();
    const intent = watchUserIntent(page);
    page.dispatchEvent(new Event('pointerdown'));
    expect(focusOpensPanel(intent)).toBe(true);
  });

  it('counts a key press, so Tab into the box opens the list', () => {
    const page = new EventTarget();
    const intent = watchUserIntent(page);
    page.dispatchEvent(new Event('keydown'));
    expect(focusOpensPanel(intent)).toBe(true);
  });

  it('ignores other events such as focus or scroll', () => {
    const page = new EventTarget();
    const intent = watchUserIntent(page);
    page.dispatchEvent(new Event('focus'));
    page.dispatchEvent(new Event('scroll'));
    expect(intent.acted()).toBe(false);
  });

  it('stops listening once stopped', () => {
    const page = new EventTarget();
    const intent = watchUserIntent(page);
    intent.stop();
    page.dispatchEvent(new Event('keydown'));
    expect(intent.acted()).toBe(false);
  });

  it('stays acted after the first press', () => {
    const page = new EventTarget();
    const intent = watchUserIntent(page);
    page.dispatchEvent(new Event('keydown'));
    page.dispatchEvent(new Event('pointerdown'));
    expect(intent.acted()).toBe(true);
  });
});

describe('focusOpensPanel', () => {
  it('does not open before the watcher is set up (the load focus comes first)', () => {
    expect(focusOpensPanel(null)).toBe(false);
  });
});
