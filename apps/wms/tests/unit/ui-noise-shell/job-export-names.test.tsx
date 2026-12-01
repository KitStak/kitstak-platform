// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const shell = vi.hoisted(() => vi.fn((_props: { title: string; exportTitle?: string }) => null));
vi.mock('@/components/jobs/list-shell', () => ({ ListShell: shell }));
vi.mock('@/components/jobs/use-permissions', () => ({
  usePermissionSet: () => ({ permissions: new Set<string>(), isLoading: false }),
}));

import { TasksListPage } from '@/components/tasks/tasks-list-page';

afterEach(cleanup);

describe('job list export names', () => {
  it.each(['order', 'count', 'replenishment'] as const)('%s tasks keep "Task details"', (kind) => {
    shell.mockClear();
    render(<TasksListPage kind={kind} />);
    const props = shell.mock.calls[0]?.[0];
    expect(props?.exportTitle).toBe('Task details');
    expect(props?.title).not.toBe('Task details');
  });
});
