/**
 * F-46 (KS-11): after "Sales CRM is ready", Home's Getting started guide stayed at 0% because the
 * install never told the guide's cached answer that boards now exist.
 */
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/query-keys';
import { shellKeys } from '@/features/shell/api';
import { refreshAfterTemplate } from './api';

const ORG = 'org-1';

function seeded(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  client.setQueryData(queryKeys.setupGuide(ORG), { percent: 0 });
  client.setQueryData(shellKeys.workspaces(ORG), []);
  client.setQueryData(shellKeys.workspaceTree(ORG, 'ws-1'), []);
  return client;
}

const stale = (client: QueryClient, key: readonly unknown[]) =>
  client.getQueryState(key)?.isInvalidated === true;

describe('refreshAfterTemplate', () => {
  it('marks the setup guide and the workspace list out of date after a solution install', () => {
    const client = seeded();
    refreshAfterTemplate(client, ORG);
    expect(stale(client, queryKeys.setupGuide(ORG))).toBe(true);
    expect(stale(client, shellKeys.workspaces(ORG))).toBe(true);
  });

  it('marks the setup guide and that workspace tree out of date after a board from a template', () => {
    const client = seeded();
    refreshAfterTemplate(client, ORG, 'ws-1');
    expect(stale(client, queryKeys.setupGuide(ORG))).toBe(true);
    expect(stale(client, shellKeys.workspaceTree(ORG, 'ws-1'))).toBe(true);
  });
});
