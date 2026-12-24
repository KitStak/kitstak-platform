// @vitest-environment jsdom
/**
 * The view only guard in a page (UX-05, docs/billing/SPEC.md 9.4): a press or a key on a control that
 * starts a change opens the one dialog and never reaches the app. Reading, a person's own view and
 * the way out keep working, and with a full plan the guard does nothing.
 */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewOnlyGuard, WRITE_COMMAND_OPERATIONS, WRITE_LABEL } from './index';

const pressed = vi.fn();
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has the dialog element without its methods.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  pressed.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (label: string, props: React.ComponentProps<'button'> = {}) => (
  <button type="button" onClick={() => pressed(label)} {...props}>
    {props.children ?? label}
  </button>
);

const page = async (children: React.ReactNode, active = true) => {
  await React.act(async () =>
    root.render(
      <>
        {children}
        <ViewOnlyGuard
          active={active}
          notice={null}
          pathname="/"
          writePaths={['/clients/new']}
          writeLabel={WRITE_LABEL}
          writePage="inline"
          homeHref="/"
        />
      </>,
    ),
  );
  // The mark goes on in the next frame.
  await React.act(async () => new Promise((done) => requestAnimationFrame(() => done(undefined))));
};
const find = (label: string) =>
  [...host.querySelectorAll<HTMLElement>('button, a, [role]')].find(
    (control) => (control.getAttribute('aria-label') ?? control.textContent) === label,
  )!;
const press = (label: string) => React.act(async () => find(label).click());
const asked = () => host.querySelector<HTMLDialogElement>('dialog')?.open ?? false;

describe('the view only guard on a page', () => {
  it.each(['Add client', 'Save changes', 'Delete', '+ New order'])(
    'stops "%s", says why and marks the control',
    async (label) => {
      await page(button(label));
      expect(find(label).hasAttribute('data-plan-write')).toBe(true);
      await press(label);
      expect(pressed).not.toHaveBeenCalled();
      expect(asked()).toBe(true);
    },
  );

  it('stops an icon button by its spoken name, and a menu row', async () => {
    await page(
      <>
        {button('Delete note', { 'aria-label': 'Delete note', children: <svg /> })}
        {button('Rename', { role: 'menuitem' })}
      </>,
    );
    for (const label of ['Delete note', 'Rename']) await press(label);
    expect(pressed).not.toHaveBeenCalled();
    expect(asked()).toBe(true);
  });

  it.each(['Enter', ' '])('stops the key "%s" on a write control', async (key) => {
    await page(button('Save', { onKeyDown: () => pressed('key') }));
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await React.act(async () => void find('Save').dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(pressed).not.toHaveBeenCalled();
    expect(asked()).toBe(true);
  });

  it('closes again, and the page reads on', async () => {
    await page(
      <>
        {button('Edit')}
        {button('Open')}
      </>,
    );
    await press('Edit');
    await press('Close');
    expect(asked()).toBe(false);
    await press('Open');
    expect(pressed.mock.calls).toEqual([['Open']]);
  });

  it.each(['Export', 'Open', 'Add filter', 'Save view', 'Import history'])(
    'lets "%s" through',
    async (label) => {
      await page(button(label));
      expect(find(label).hasAttribute('data-plan-write')).toBe(false);
      await press(label);
      expect(pressed).toHaveBeenCalledWith(label);
      expect(asked()).toBe(false);
    },
  );

  it('lets a part of the page that opted out, a tab and the plan banner through', async () => {
    await page(
      <>
        <div data-plan-read="">{button('Add rule')}</div>
        {button('New', { role: 'tab' })}
        <div className="ks-planbanner">{button('Update card')}</div>
      </>,
    );
    for (const label of ['Add rule', 'New', 'Update card']) await press(label);
    expect(pressed.mock.calls.flat()).toEqual(['Add rule', 'New', 'Update card']);
    expect(asked()).toBe(false);
  });

  it('does nothing while the plan is full', async () => {
    await page(button('Delete'), false);
    expect(find('Delete').hasAttribute('data-plan-write')).toBe(false);
    await press('Delete');
    expect(pressed).toHaveBeenCalledWith('Delete');
    expect(host.querySelector('dialog')).toBeNull();
  });

  it('catches a control that appears later', async () => {
    await page(button('Open'));
    await page(button('Archive'));
    await press('Archive');
    expect(pressed).not.toHaveBeenCalled();
    expect(asked()).toBe(true);
  });

  it('opens a record whose name starts with a write word, and stops the icon that edits it (F-211)', async () => {
    const name = 'Transfer Logistics Inc';
    await React.act(async () =>
      root.render(
        <>
          {button(name)}
          {button(`Edit ${name}`, { 'aria-label': `Edit ${name}`, children: <svg /> })}
          <ViewOnlyGuard
            active
            notice={null}
            pathname="/"
            writeLabel={WRITE_COMMAND_OPERATIONS}
            writeIconLabel={WRITE_LABEL}
          />
        </>,
      ),
    );
    await React.act(async () => new Promise((done) => requestAnimationFrame(() => done(undefined))));
    expect(find(name).hasAttribute('data-plan-write')).toBe(false);
    expect(find(`Edit ${name}`).hasAttribute('data-plan-write')).toBe(true);
    await press(name);
    expect(pressed.mock.calls).toEqual([[name]]);
    expect(asked()).toBe(false);
    await press(`Edit ${name}`);
    expect(pressed).toHaveBeenCalledOnce();
    expect(asked()).toBe(true);
  });
});
