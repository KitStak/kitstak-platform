// @vitest-environment jsdom
/**
 * Avatar, checkbox, switch, empty state and the person picker, shared by every app (UX-02). The
 * apps re-export these, so one test covers what a person sees in all of them.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Avatar, AvatarGroup, initialsFor } from './primitives/avatar';
import { Checkbox, Switch } from './primitives/checkbox';
import { EmptyState } from './primitives/empty-state';
import { TooltipProvider } from './primitives/tooltip';
import { UserPicker } from './primitives/user-picker';

it('reads initials from a name', () => {
  expect(initialsFor('Ada Lovelace')).toBe('AL');
  expect(initialsFor('ada')).toBe('AD');
});

it('names an avatar for screen readers, and hides one whose name is written next to it', () => {
  const named = renderToStaticMarkup(<Avatar name="Ada Lovelace" showTooltip={false} />);
  expect(named).toContain('<span class="sr-only">Ada Lovelace</span>');
  const decorative = renderToStaticMarkup(<Avatar name="Ada Lovelace" decorative />);
  expect(decorative).toContain('aria-hidden="true"');
  expect(decorative).not.toContain('sr-only');
});

it('counts one person as "1 person" in an avatar group', () => {
  const group = (people: { id: string; name: string }[]) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <AvatarGroup people={people} />
      </TooltipProvider>,
    );
  expect(group([{ id: '1', name: 'Ada' }])).toContain('aria-label="1 person"');
  expect(
    group([
      { id: '1', name: 'Ada' },
      { id: '2', name: 'Grace' },
    ]),
  ).toContain('aria-label="2 people"');
});

it('ties a checkbox and a switch to their labels and reports a change', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const checked = vi.fn();
  const switched = vi.fn();
  try {
    await act(async () => {
      root.render(
        <>
          <Checkbox label="Send a copy" onCheckedChange={checked} />
          <Switch label="Quiet hours" onCheckedChange={switched} />
        </>,
      );
    });
    const box = host.querySelector<HTMLElement>('[role="checkbox"]')!;
    const toggle = host.querySelector<HTMLElement>('[role="switch"]')!;
    expect(host.querySelector(`label[for="${box.id}"]`)?.textContent).toContain('Send a copy');
    expect(host.querySelector(`label[for="${toggle.id}"]`)?.textContent).toContain('Quiet hours');
    await act(async () => box.click());
    await act(async () => toggle.click());
    expect(checked).toHaveBeenCalledWith(true);
    expect(switched).toHaveBeenCalledWith(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('draws an empty state with the heading level the page asks for', () => {
  const html = renderToStaticMarkup(<EmptyState title="Nothing here yet" description="Add the first one." />);
  expect(html).toContain('<h3');
  expect(html).toContain('Add the first one.');
  expect(renderToStaticMarkup(<EmptyState title="Page not found" titleAs="h1" />)).toContain('<h1');
});

it('shows the chosen person on the picker button', () => {
  const html = renderToStaticMarkup(
    <TooltipProvider>
      <UserPicker
        people={[
          { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com' },
          { id: 'u2', name: 'Grace Hopper', email: 'grace@example.com' },
        ]}
        value="u2"
        onChange={() => {}}
      />
    </TooltipProvider>,
  );
  expect(html).toContain('Grace Hopper');
  expect(html).not.toContain('Ada Lovelace');
});
