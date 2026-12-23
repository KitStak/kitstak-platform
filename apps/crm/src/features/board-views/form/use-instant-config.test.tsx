import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useInstantConfig } from './use-instant-config';

let cache: { title: string };
let notify: () => void;
let host: HTMLDivElement;
let root: Root;

/** A text box over a cache that, like the query cache, tells the page about a change later. */
function Title() {
  const [stored, setStored] = useState(cache);
  useEffect(() => {
    notify = () => setStored(cache);
  }, []);
  const [config, show] = useInstantConfig(stored);
  return (
    <input
      value={(config as { title: string }).title}
      onChange={(event) => {
        cache = { title: event.target.value };
        show(cache);
      }}
    />
  );
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  cache = { title: 'Deals intake' };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Title />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const box = () => host.querySelector('input') as HTMLInputElement;
/** One key at the cursor, the way a browser does it: the text and cursor change, then `input` fires. */
const type = (key: string) =>
  act(async () => {
    const at = box().selectionStart ?? 0;
    const next = box().value.slice(0, at) + key + box().value.slice(at);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box(), next);
    box().setSelectionRange(at + 1, at + 1);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });

it('keeps the cursor where someone types, before and after the cache catches up', async () => {
  box().setSelectionRange(0, 0);
  await type('N');
  await type('e');
  await act(async () => notify());
  await type('w');
  expect(box().value).toBe('NewDeals intake');
  expect(box().selectionStart).toBe(3);
});

it('shows a later change from elsewhere over its own edit', async () => {
  await type('!');
  await act(async () => {
    cache = { title: 'Renamed by a colleague' };
    notify();
  });
  expect(box().value).toBe('Renamed by a colleague');
});
