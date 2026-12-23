/**
 * Calls a KitStak app's own API with the person's platform API token. The token is sent only to the
 * configured address, never followed across a redirect, and never put in a message or a log.
 */

const TIMEOUT_MS = 45_000;

export interface TokenInfo {
  readonly name: string | null;
  readonly expiresAt: string | null;
  readonly scopes: readonly string[];
  readonly org: { readonly id: string; readonly slug: string; readonly name: string };
  readonly user: { readonly id: string; readonly name: string };
  readonly role: string;
}

/** An answer the app refused, or no answer. `message` is plain words and safe to show. */
export class AppApiError extends Error {}

interface Issue {
  readonly path: string;
  readonly message: string;
}

/** The CRM answers `{ ok, data }`, Projects and Pulse answer `{ data }`; errors are `{ error }` in all. */
interface Reply {
  readonly data?: unknown;
  readonly meta?: { readonly dryRun?: boolean };
  readonly error?: {
    readonly message?: string;
    readonly details?: { readonly issues?: readonly Issue[] };
    readonly fields?: Readonly<Record<string, string>>;
  };
}

export interface AppRequest {
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly path: string;
  readonly body?: unknown;
  /** `null`: a read, which may be sent as POST. */
  readonly dryRun: boolean | null;
  /** For a change that takes the app minutes. Default 45 seconds. */
  readonly timeoutMs?: number;
}

export class AppApi {
  constructor(
    /** "KitStak CRM", for messages. */
    protected readonly appName: string,
    protected readonly baseUrl: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  protected async send<T>(request: AppRequest): Promise<T> {
    const { method, path, body, dryRun } = request;
    let response: Response;
    let text: string;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(request.timeoutMs ?? TIMEOUT_MS),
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
      throw new AppApiError(
        dryRun === false
          ? `${this.appName} did not answer at ${this.baseUrl}. The change may or may not have been saved: look it up before trying again.`
          : `${this.appName} did not answer at ${this.baseUrl}. Nothing was changed.`,
      );
    }
    const reply = parseReply(text);
    if (!response.ok || !reply || reply.error || !Object.hasOwn(reply, 'data')) {
      // A refusal from the app is certain. A gateway error, or an answer we cannot read, is not: the
      // app may have saved before it.
      const unsure = dryRun === false && (!reply?.error || response.status >= 500);
      throw new AppApiError(
        this.explain(response, reply) +
          (unsure ? '\nThe change may or may not have been saved: look it up before trying again.' : ''),
      );
    }
    // A server that does not know dry runs would have written. It must say so before we believe it.
    if (dryRun && reply.meta?.dryRun !== true) {
      throw new AppApiError(
        `${this.appName} did not confirm the dry run, so the change may have been saved. Look it up before doing anything else.`,
      );
    }
    return reply.data as T;
  }

  private explain(response: Response, reply: Reply | null): string {
    const message = reply?.error?.message ?? `${this.appName} answered with status ${response.status}.`;
    // CRM lists every issue in `details.issues` and repeats the first per field in `fields`: say each once.
    const listed = (reply?.error?.details?.issues ?? []).map((issue) => `${issue.path}: ${issue.message}`);
    const issues =
      listed.length > 0
        ? listed
        : Object.entries(reply?.error?.fields ?? {}).map(([field, problem]) => `${field}: ${problem}`);
    const wait =
      response.status === 429 ? ` Try again in ${response.headers.get('retry-after') ?? '60'} seconds.` : '';
    return [message + wait, ...issues.slice(0, 20)].join('\n');
  }
}

function parseReply(text: string): Reply | null {
  try {
    const reply: unknown = JSON.parse(text);
    return typeof reply === 'object' && reply !== null && !Array.isArray(reply) ? (reply as Reply) : null;
  } catch {
    return null;
  }
}
