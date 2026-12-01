/** The CRM's own API (apps/crm), on the routes that accept a platform API token. */
import { AppApi, type TokenInfo } from './app-api.js';
import type { CrmColumn, CrmMember } from './crm-values.js';

export interface CrmBoard {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly kind: string;
}

export interface CrmGroup {
  readonly id: string;
  readonly title: string;
}

export interface CrmItem {
  readonly id: string;
  readonly boardId: string;
  readonly groupId: string;
  readonly parentItemId: string | null;
  readonly name: string;
  readonly values: Readonly<Record<string, unknown>>;
}

export class CrmApi extends AppApi {
  constructor(baseUrl: string, token: string, fetcher?: typeof fetch) {
    super('KitStak CRM', baseUrl, token, fetcher);
  }

  read<T>(path: string): Promise<T> {
    return this.send<T>({ method: 'GET', path, dryRun: null });
  }

  write<T>(method: 'POST' | 'PATCH', path: string, body: unknown, dryRun: boolean): Promise<T> {
    return this.send<T>({ method, path, body, dryRun });
  }

  info(): Promise<TokenInfo> {
    return this.read('/api/v1/platform-token');
  }

  members(): Promise<CrmMember[]> {
    return this.read('/api/v1/members');
  }

  columns(boardId: string): Promise<CrmColumn[]> {
    return this.read(`/api/v1/boards/${boardId}/columns`);
  }

  groups(boardId: string): Promise<CrmGroup[]> {
    return this.read(`/api/v1/boards/${boardId}/groups`);
  }
}
