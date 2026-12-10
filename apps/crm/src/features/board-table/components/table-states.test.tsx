import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyBoard } from './table-states';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('EmptyBoard', () => {
  it('uses the real plural and has one primary action', () => {
    const onAdd = vi.fn();
    act(() =>
      root.render(
        <EmptyBoard
          noun="Activity"
          canEdit
          onAdd={onAdd}
          onImport={() => undefined}
          onSetUp={() => undefined}
        />,
      ),
    );
    expect(host.textContent).toContain('No activities yet');
    expect(host.textContent).not.toContain('Activitys');
    const add = host.querySelector<HTMLButtonElement>('[data-testid="empty-board-add"]');
    expect(add?.textContent).toBe('New activity');
    act(() => add?.click());
    expect(onAdd).toHaveBeenCalledOnce();
    expect(host.querySelectorAll('button')).toHaveLength(3);
  });

  it('offers nothing to someone who cannot edit', () => {
    act(() => root.render(<EmptyBoard noun="Deal" canEdit={false} onAdd={() => undefined} />));
    expect(host.querySelectorAll('button')).toHaveLength(0);
    expect(host.textContent).toContain('No deals yet');
  });
});
