// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Button } from './primitives/button';
import { ToggleGroup } from './primitives/toggle-group';
import { cn } from './primitives/cn';

it('keeps text color and overrides the custom type scale independently', () => {
  expect(cn('text-fg text-2xs', 'text-md')).toBe('text-fg text-md');
});

it('keeps a loading action disabled and preserves the label on server render', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<Button loading>Saving</Button>);
  const button = host.querySelector('button')!;
  expect(button.type).toBe('button');
  expect(button.disabled).toBe(true);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button.textContent).toBe('Saving');
  expect(button.querySelector('svg')).toBeTruthy();
});

it('skips disabled options and moves keyboard focus with selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const change = vi.fn();
  try {
    await act(async () => {
      root.render(
        <ToggleGroup
          label="Density"
          value="small"
          onValueChange={change}
          options={[
            { value: 'small', label: 'Small' },
            { value: 'medium', label: 'Medium', disabled: true },
            { value: 'large', label: 'Large' },
          ]}
        />,
      );
    });
    const options = host.querySelectorAll('button');
    expect(options[0]!.getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      options[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith('large');
    expect(document.activeElement).toBe(options[2]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
