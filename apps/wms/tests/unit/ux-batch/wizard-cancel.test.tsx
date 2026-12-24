// @vitest-environment jsdom
/** UX-01: Cancel asks about unsaved changes, like Escape, the close button, a link and a reload. */
import '../foundation-f4a/dom-shims';
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { z } from 'zod';

vi.mock('next/navigation', () => ({
  usePathname: () => '/x',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { Button } from '@/components/ui/button';
import { Drawer, useDrawerClose } from '@/components/ui/drawer';
import { TextField } from '@/components/ui/text-field';
import { UNSAVED_TITLE } from '@/components/ui/unsaved-changes';
import { Wizard, type WizardStep } from '@/components/ui/wizard';

const steps: readonly WizardStep<{ name: string }>[] = [
  {
    key: 'general',
    label: 'General',
    schema: z.object({ name: z.string() }),
    render: ({ form }) => <TextField aria-label="Name" {...form.register('name')} />,
  },
];

const showWizard = (onCancel: () => void) =>
  render(
    <Wizard<{ name: string }>
      steps={steps}
      defaultValues={{ name: '' }}
      draftScope={false}
      onComplete={() => {}}
      onCancel={onCancel}
    />,
  );
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

describe('Cancel in a wizard', () => {
  it('leaves at once when nothing was typed', async () => {
    const onCancel = vi.fn();
    showWizard(onCancel);
    await press('Cancel');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(UNSAVED_TITLE)).toBeNull();
  });

  it('asks first once something was typed: Stay keeps it, Leave cancels', async () => {
    const onCancel = vi.fn();
    showWizard(onCancel);
    await userEvent.type(screen.getByRole('textbox'), 'Dock 4');
    await press('Cancel');
    expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();

    await press('Stay');
    await waitFor(() => expect(screen.queryByText(UNSAVED_TITLE)).toBeNull());
    expect(onCancel).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Dock 4');

    await press('Cancel');
    await screen.findByText(UNSAVED_TITLE);
    await press('Leave');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('useDrawerClose', () => {
  function Body() {
    return <Button onClick={useDrawerClose()}>Cancel</Button>;
  }
  const showDrawer = (dirty: boolean, onOpenChange: (open: boolean) => void) =>
    render(
      <Drawer open dirty={dirty} onOpenChange={onOpenChange} title="New count">
        <Body />
      </Drawer>,
    );

  it('closes a clean drawer at once', async () => {
    const onOpenChange = vi.fn();
    showDrawer(false, onOpenChange);
    await press('Cancel');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks first in a drawer with unsaved changes', async () => {
    const onOpenChange = vi.fn();
    showDrawer(true, onOpenChange);
    await press('Cancel');
    expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
    await press('Leave');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each(['counts/count-plan-drawer.tsx', 'admin/data-setup/lookup-page.tsx'])(
    '%s closes its form through it',
    (file) => {
      expect(readFileSync(`src/components/${file}`, 'utf8')).toMatch(/= useDrawerClose\(\)/);
    },
  );
});

it('no wizard asks a second question of its own', () => {
  const files = globSync('src/components/**/*.tsx').filter((file) =>
    readFileSync(file, 'utf8').includes('<Wizard<'),
  );
  expect(files.length).toBeGreaterThan(10);
  for (const file of files) expect(readFileSync(file, 'utf8'), file).not.toMatch(/Discard unsaved changes\?/);
});
