import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CreateTaskDialog } from './create-task-dialog';

const state = vi.hoisted(() => ({ denied: false, post: vi.fn() }));
vi.mock('@/features/shell/org-context', () => ({ useOrg: () => ({ user: { id: 'me' } }) }));
vi.mock('@/lib/hooks/org-context', () => ({ useOrgId: () => 'org' }));
vi.mock('@/lib/hooks', () => ({ errorMessage: vi.fn() }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
  useMutation: () => ({ mutateAsync: state.post }),
  useQuery: () => ({
    isSuccess: !state.denied,
    isError: state.denied,
    error: state.denied ? { status: 402 } : null,
    data: { projects: [{ id: 'project', name: 'Local project', key: 'LP', statuses: [] }], people: [] },
  }),
}));

it('hides a cached CRM project selection and refuses task submission after denial', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = () =>
    act(() =>
      root.render(
        <CreateTaskDialog
          open
          itemId="item"
          recordName="Local record"
          term="Deal"
          projectId="project"
          onOpenChange={vi.fn()}
        />,
      ),
    );
  try {
    render();
    const submit = document.querySelector<HTMLButtonElement>('[data-testid="crm-task-submit"]')!;
    expect(submit.disabled).toBe(false);
    const title = document.querySelector<HTMLInputElement>('[data-testid="crm-task-title"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'Task');
      title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    state.denied = true;
    render();
    expect(submit.disabled).toBe(true);
    expect(document.body.textContent).not.toContain('Local project');
    act(() => {
      submit.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(state.post).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
