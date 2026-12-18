// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CrmAccountPicker } from './crm-account-picker';
import { ClientWizardDrawer } from '../clients/client-wizard';
import { ProjectTasksCard } from '../projects/project-tasks-card';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/clients',
  useSearchParams: () => new URLSearchParams(),
}));

const state = vi.hoisted(() => ({ denied: false, idOnly: false, post: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/lib/api-client', () => ({ apiFetch: state.post }));
vi.mock('@/lib/query-client', () => ({
  useApiQuery: (key: string[]) => {
    const denied = state.denied && (state.idOnly ? key[0] === 'crm-account' : key[1] !== 'order');
    return {
      isSuccess: !denied,
      isError: denied,
      error: denied ? { status: 402 } : null,
      data: {
        data: {
          available: true,
          work: { tasks: [], projects: [] },
          projects: [{ id: 'project', name: 'Local project', key: 'LP', statuses: [] }],
          people: [],
          accounts: [{ id: 'account', name: 'Local account' }],
        },
      },
    };
  },
}));
afterEach(() => {
  cleanup();
  state.denied = false;
  state.idOnly = false;
});

it('removes cached CRM accounts on a denied refetch', () => {
  const onPick = vi.fn();
  const view = render(<CrmAccountPicker onPick={onPick} />);
  expect(screen.getByText('Local account')).toBeTruthy();
  state.denied = true;
  view.rerender(<CrmAccountPicker onPick={onPick} />);
  expect(screen.queryByText('Local account')).toBeNull();
  expect(screen.queryByTestId('crm-account-option')).toBeNull();
});

it('refuses WMS task submission after losing access to a cached project', () => {
  const card = () => <ProjectTasksCard kind="order" recordId="one" recordLabel="Order 1" />;
  const view = render(card());
  fireEvent.click(screen.getByTestId('wms-create-task'));
  fireEvent.change(screen.getByTestId('wms-task-title'), { target: { value: 'Test' } });
  const submit = screen.getByTestId('wms-task-submit') as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  state.denied = true;
  view.rerender(card());
  expect(submit.disabled).toBe(true);
  expect(screen.queryByText('Local project')).toBeNull();
  fireEvent.submit(submit.closest('form')!);
  expect(state.post).not.toHaveBeenCalled();
});

it('detaches a denied CRM prefill, clears untouched names and preserves user edits', async () => {
  state.idOnly = true;
  const drawer = () => (
    <ClientWizardDrawer
      open
      editId={null}
      startAccountId="account"
      onOpenChange={vi.fn()}
      onSaved={vi.fn()}
    />
  );
  const view = render(drawer());
  expect(await screen.findByText('Starting from CRM account Local account')).toBeTruthy();
  const display = screen.getByPlaceholderText('e.g. Copperline Coffee') as HTMLInputElement;
  const official = screen.getByPlaceholderText('e.g. Copperline Coffee Roasters LLC') as HTMLInputElement;
  expect(official.value).toBe('Local account');
  fireEvent.change(display, { target: { value: 'Manual edit' } });
  state.denied = true;
  view.rerender(drawer());
  expect(screen.queryByText('Starting from CRM account Local account')).toBeNull();
  expect(official.value).toBe('');
  expect(display.value).toBe('Manual edit');
  state.denied = false;
  view.rerender(drawer());
  expect(screen.queryByText('Starting from CRM account Local account')).toBeNull();
});
