// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ColorPicker } from './primitives/color-picker';
import { StatusPill } from './primitives/badge';
import { LABEL_COLORS, LABEL_COLOR_NAMES, toLabelColor } from './primitives/label-color';

it('preserves the stored colors and readable status labels', () => {
  expect(new Set(LABEL_COLORS).size).toBe(24);
  for (const color of LABEL_COLORS) {
    expect(toLabelColor(color)).toBe(color);
    const label = LABEL_COLOR_NAMES[color];
    expect(renderToStaticMarkup(<StatusPill label={label} color={color} />)).toContain(label);
  }
  expect(toLabelColor('unknown')).toBe('gray');
});

it('keeps one tab stop and moves focus across rows without changing the selection', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const change = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    React.act(() => root.render(<ColorPicker value="green" onChange={change} />));
    const colors = host.querySelectorAll<HTMLButtonElement>('[role=radio]');
    expect(colors.length).toBe(24);
    expect(host.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    const current = host.querySelector<HTMLButtonElement>('[aria-checked=true]');
    expect(current?.getAttribute('aria-label')).toBe('Green');
    current?.focus();
    current?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(colors[8]);
    expect(change).not.toHaveBeenCalled();
    colors[8]?.click();
    expect(change).toHaveBeenCalledWith('teal');
  } finally {
    React.act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
