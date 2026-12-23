// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteEarlyTask } from '@/lib/hooks/early-tasks';
import { useProjectTasks } from '@/lib/hooks/use-data';
import type { ProjectDetail, TaskSummary } from '@/lib/types';
import { ProjectProvider } from './project-context';

const project = { key: 'OPS', statuses: [], sections: [], labels: [] } as unknown as ProjectDetail;
const task = (id: string) => ({ id, key: id, title: id }) as unknown as TaskSummary;

function Titles() {
  return <p>{(useProjectTasks('OPS').data ?? []).map((t) => t.title).join(' ')}</p>;
}

describe('the task list of a project page', () => {
  let queryClient: QueryClient;
  let host: HTMLElement;
  let root: Root;
  const asked: string[] = [];

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    asked.length = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push(url);
      return Response.json({ data: url.endsWith('/tasks') ? [task('old'), task('new')] : [] });
    });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  const open = async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <ProjectProvider
            initial={project}
            initialTasks={[task('old')]}
            initialPeople={[]}
            loadedAt={Date.now()}
          >
            <Titles />
          </ProjectProvider>
        </QueryClientProvider>,
      ),
    );
    await act(async () => new Promise((done) => setTimeout(done, 20)));
  };
  const taskReads = () => asked.filter((url) => url.endsWith('/projects/OPS/tasks')).length;

  it('keeps the list from the server and does not read it twice', async () => {
    await open();
    expect(host.textContent).toBe('old');
    expect(taskReads()).toBe(0);
  });

  it('reads the list again when a task was added before the page was ready', async () => {
    noteEarlyTask(queryClient, 'OPS');
    await open();
    expect(host.textContent).toBe('old new');
    expect(taskReads()).toBe(1);
  });

  it('leaves the list alone for an early task of another project', async () => {
    noteEarlyTask(queryClient, 'PEAK');
    await open();
    expect(taskReads()).toBe(0);
  });

  it('notes nothing once the list is in the cache', async () => {
    queryClient.setQueryData(['project', 'OPS', 'tasks'], [task('old')]);
    noteEarlyTask(queryClient, 'OPS');
    queryClient.clear();
    await open();
    expect(taskReads()).toBe(0);
  });
});
