/**
 * Calls the CRM's own API with the person's platform API token. The token is sent only to the
 * configured CRM address, never followed across a redirect, and never put in a message or a log.
 */
import type { CrmColumn, CrmMember } from './crm-values.js';

const TIMEOUT_MS = 45_000;

export interface TokenInfo {
  readonly name: string | null;
  readonly expiresAt: string | null;
  readonly scopes: readonly string[];
  readonly org: { readonly id: string; readonly slug: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string };
  readonly role: string;
  readonly permissions: readonly string[];
}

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

interface Issue {
  readonly path: string;
  readonly message: string;
}

/** An answer the CRM refused, or no answer. `message` is plain words and safe to show. */
export class CrmApiError extends Error {}

type Method = 'GET' | 'POST' | 'PATCH';

export class CrmApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  get url(): string {
    return this.baseUrl;
  }

  read<T>(path: string): Promise<T> {
    return this.send<T>('GET', path);
  }

  write<T>(method: 'POST' | 'PATCH', path: string, body: unknown, dryRun: boolean): Promise<T> {
    return this.send<T>(method, path, body, dryRun);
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

  private async send<T>(method: Method, path: string, body?: unknown, dryRun = false): Promise<T> {
    let response: Response;
    let text: string;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(dryRun ? { 'x-kitstak-dry-run': '1' } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch {
      throw new CrmApiError(
        method === 'GET' || dryRun
          ? `KitStak CRM did not answer at ${this.baseUrl}. Nothing was changed.`
          : `KitStak CRM did not answer at ${this.baseUrl}. The change may or may not have been saved: look the record up before trying again.`,
      );
    }
    const reply = parseReply(text);
    if (!response.ok || reply?.ok !== true) throw new CrmApiError(explain(response, reply));
    // A server that does not know dry runs would have written. It must say so before we believe it.
    if (dryRun && reply.meta?.dryRun !== true) {
      throw new CrmApiError('This CRM did not confirm the dry run, so the change may have been saved. Look the record up before doing anything else.');
    }
    return reply.data as T;
  }
}

interface Reply {
  readonly ok?: boolean;
  readonly data?: unknown;
  readonly meta?: { readonly dryRun?: boolean };
  readonly error?: { readonly code?: string; readonly message?: string; readonly details?: { readonly issues?: readonly Issue[] } };
}

function parseReply(text: string): Reply | null {
  try {
    return JSON.parse(text) as Reply;
  } catch {
    return null;
  }
}

function explain(response: Response, reply: Reply | null): string {
  const message = reply?.error?.message ?? `KitStak CRM answered with status ${response.status}.`;
  const issues = (reply?.error?.details?.issues ?? []).slice(0, 20).map((issue) => `${issue.path}: ${issue.message}`);
  const wait = response.status === 429 ? ` Try again in ${response.headers.get('retry-after') ?? '60'} seconds.` : '';
  return [message + wait, ...issues].join('\n');
}
