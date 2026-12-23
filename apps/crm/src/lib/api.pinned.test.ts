/**
 * Pins what the CRM browser client throws for a failed answer (T-13), so the move to the shared
 * reader `readApiError` cannot change it. Every expectation here is what the client did before
 * the move, except the bodies with no `error` object: the client threw a raw TypeError for those
 * until F-159.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadCsv } from '@/features/admin/api';
import { requestExport, uploadForParse } from '@/features/import-export/api';
import { ApiClientError, apiRequest, apiRequestWithMeta, apiUpload } from './api';

const ORG = 'org_1';

function answer(status: number, body: unknown, headers?: Record<string, string>): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(status === 204 ? null : text, { status, headers });
}

function stubFetch(response: Response | Error) {
  const fetchMock = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function thrown(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to fail');
}

/** Everything a caller, a spread or a log can see on the error. */
function seen(error: unknown) {
  expect(error).toBeInstanceOf(ApiClientError);
  expect(error).toBeInstanceOf(Error);
  const e = error as ApiClientError;
  return { name: e.name, code: e.code, message: e.message, status: e.status, details: e.details };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiRequest: a failed answer', () => {
  it('passes on the contract error: code, message, status and details', async () => {
    const details = { issues: [{ path: 'body.name', message: 'Too long' }] };
    stubFetch(
      answer(422, {
        ok: false,
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some fields are invalid',
          fields: { 'body.name': 'Too long' },
          details,
        },
      }),
    );
    const error = await thrown(apiRequest('/boards', { orgId: ORG }));
    expect(seen(error)).toEqual({
      name: 'ApiClientError',
      code: 'VALIDATION_FAILED',
      message: 'Some fields are invalid',
      status: 422,
      details,
    });
  });

  it('has only these own properties, so a spread or a log shows nothing else', async () => {
    stubFetch(answer(404, { ok: false, error: { code: 'NOT_FOUND', message: 'No such board' } }));
    const error = (await thrown(apiRequest('/boards/x'))) as ApiClientError;
    expect(Object.keys(error).sort()).toEqual(['code', 'details', 'name', 'status']);
    expect({ ...error }).toEqual({
      name: 'ApiClientError',
      code: 'NOT_FOUND',
      status: 404,
      details: undefined,
    });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      name: 'ApiClientError',
      code: 'NOT_FOUND',
      status: 404,
    });
  });

  it('reads the contract error without the older `ok` key next to it', async () => {
    stubFetch(answer(403, { error: { code: 'FORBIDDEN', message: 'You cannot do that' } }));
    expect(seen(await thrown(apiRequest('/boards')))).toEqual({
      name: 'ApiClientError',
      code: 'FORBIDDEN',
      message: 'You cannot do that',
      status: 403,
      details: undefined,
    });
  });

  it('reads requestId and module next to the code without putting them on the error', async () => {
    stubFetch(
      answer(402, {
        ok: false,
        error: {
          code: 'entitlement.missing',
          message: 'Your plan does not include the CRM',
          module: 'crm',
          requestId: 'req_1',
        },
      }),
    );
    const error = await thrown(apiRequest('/boards'));
    expect(seen(error)).toEqual({
      name: 'ApiClientError',
      code: 'entitlement.missing',
      message: 'Your plan does not include the CRM',
      status: 402,
      details: undefined,
    });
    expect(Object.keys(error as object).sort()).toEqual(['code', 'details', 'name', 'status']);
  });

  it('a 401 is the server error as sent, with no redirect and no retry', async () => {
    const fetchMock = stubFetch(
      answer(401, { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue' } }),
    );
    expect(seen(await thrown(apiRequest('/me')))).toEqual({
      name: 'ApiClientError',
      code: 'UNAUTHENTICATED',
      message: 'Sign in to continue',
      status: 401,
      details: undefined,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a 401 that is not JSON is an unexpected response, not a sign in message', async () => {
    stubFetch(answer(401, '<html>Sign in</html>'));
    expect(seen(await thrown(apiRequest('/me')))).toEqual({
      name: 'ApiClientError',
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response from the server.',
      status: 401,
      details: undefined,
    });
  });

  it('a 429 is the server error as sent: retry-after is not read and nothing is retried', async () => {
    const fetchMock = stubFetch(
      answer(
        429,
        {
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests',
            details: { retryAfterSeconds: 30 },
          },
        },
        { 'retry-after': '30' },
      ),
    );
    expect(seen(await thrown(apiRequest('/search', { query: { q: 'a' } })))).toEqual({
      name: 'ApiClientError',
      code: 'RATE_LIMITED',
      message: 'Too many requests',
      status: 429,
      details: { retryAfterSeconds: 30 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a 429 that is not JSON says nothing about waiting', async () => {
    stubFetch(answer(429, 'Too Many Requests', { 'retry-after': '30' }));
    expect(seen(await thrown(apiRequest('/search')))).toEqual({
      name: 'ApiClientError',
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response from the server.',
      status: 429,
      details: undefined,
    });
  });

  it.each([
    ['a proxy page', 502, '<html><body>Bad gateway</body></html>'],
    ['an empty body', 500, ''],
    ['an empty body on a success status', 200, ''],
    ['text on a success status', 200, 'OK'],
  ])('%s is an unexpected response with the status', async (_name, status, body) => {
    stubFetch(answer(status, body));
    expect(seen(await thrown(apiRequest('/boards')))).toEqual({
      name: 'ApiClientError',
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response from the server.',
      status,
      details: undefined,
    });
  });

  it('an answer with no body (204) is an unexpected response', async () => {
    stubFetch(answer(204, null));
    expect(seen(await thrown(apiRequest('/boards')))).toMatchObject({
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response from the server.',
      status: 204,
    });
  });

  it('a failed fetch is a network error with status 0', async () => {
    stubFetch(new TypeError('fetch failed'));
    expect(seen(await thrown(apiRequest('/boards')))).toEqual({
      name: 'ApiClientError',
      code: 'NETWORK_ERROR',
      message: 'Network error. Check your connection and try again.',
      status: 0,
      details: undefined,
    });
  });

  it('an aborted request rethrows the abort, not a client error', async () => {
    const abort = new DOMException('Aborted', 'AbortError');
    stubFetch(abort);
    expect(await thrown(apiRequest('/boards'))).toBe(abort);
  });

  it('trusts the body, not the status: `ok: true` on a 500 resolves with the data', async () => {
    stubFetch(answer(500, { ok: true, data: { id: 'b1' } }));
    await expect(apiRequest('/boards/b1')).resolves.toEqual({ id: 'b1' });
  });

  it('a failure on a success status is still thrown, with that status', async () => {
    stubFetch(answer(200, { ok: false, error: { code: 'CONFLICT', message: 'Already changed' } }));
    expect(seen(await thrown(apiRequest('/boards')))).toEqual({
      name: 'ApiClientError',
      code: 'CONFLICT',
      message: 'Already changed',
      status: 200,
      details: undefined,
    });
  });

  it('apiRequestWithMeta and apiUpload throw the same error', async () => {
    const body = { ok: false, error: { code: 'FORBIDDEN', message: 'No access', details: { a: 1 } } };
    const expected = {
      name: 'ApiClientError',
      code: 'FORBIDDEN',
      message: 'No access',
      status: 403,
      details: { a: 1 },
    };
    stubFetch(answer(403, body));
    expect(seen(await thrown(apiRequestWithMeta('/boards')))).toEqual(expected);
    stubFetch(answer(403, body));
    expect(seen(await thrown(apiUpload('/assets', new FormData())))).toEqual(expected);
  });
});

describe('apiRequest: an `error` that is not quite the contract is passed on as sent', () => {
  it('keeps the code and message when `error` has a key the contract does not know', async () => {
    stubFetch(
      answer(409, {
        ok: false,
        error: { code: 'CONFLICT', message: 'Someone else changed this', hint: 'reload', details: [1] },
      }),
    );
    expect(seen(await thrown(apiRequest('/items/i1')))).toEqual({
      name: 'ApiClientError',
      code: 'CONFLICT',
      message: 'Someone else changed this',
      status: 409,
      details: [1],
    });
  });

  it('keeps a code with an empty message', async () => {
    stubFetch(answer(400, { ok: false, error: { code: 'BAD_REQUEST', message: '' } }));
    expect(seen(await thrown(apiRequest('/items')))).toEqual({
      name: 'ApiClientError',
      code: 'BAD_REQUEST',
      message: '',
      status: 400,
      details: undefined,
    });
  });

  it('keeps a message that came without a code', async () => {
    stubFetch(answer(400, { ok: false, error: { message: 'Nope' } }));
    expect(seen(await thrown(apiRequest('/items')))).toEqual({
      name: 'ApiClientError',
      code: undefined,
      message: 'Nope',
      status: 400,
      details: undefined,
    });
  });
});

describe('apiRequest: bodies with no `error` object (F-159)', () => {
  it('the older body with the message as a string in `error` keeps its message and code', async () => {
    stubFetch(answer(403, { error: 'Not allowed', code: 'FORBIDDEN' }));
    expect(seen(await thrown(apiRequest('/boards')))).toEqual({
      name: 'ApiClientError',
      code: 'FORBIDDEN',
      message: 'Not allowed',
      status: 403,
      details: undefined,
    });
  });

  it.each([
    ['an empty object', {}],
    ['`ok: false` with no error', { ok: false }],
    ['`error: null`', { ok: false, error: null }],
    ['JSON null', null],
    ['an array', []],
    ['`error` as an array', { ok: false, error: [] }],
    ['an empty string in `error`', { ok: false, error: '' }],
    ['a WMS style success body', { success: true, data: 1 }],
  ])('%s is an unexpected response with the status', async (_name, body) => {
    stubFetch(answer(500, body));
    expect(seen(await thrown(apiRequest('/boards')))).toEqual({
      name: 'ApiClientError',
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response from the server.',
      status: 500,
      details: undefined,
    });
  });
});

describe('downloadCsv (admin): a failed answer', () => {
  const call = () => downloadCsv(ORG, '/admin/audit/export');

  it('uses the server message, always with the code INTERNAL and no details', async () => {
    stubFetch(
      answer(403, { ok: false, error: { code: 'FORBIDDEN', message: 'Admins only', details: { a: 1 } } }),
    );
    expect(seen(await thrown(call()))).toEqual({
      name: 'ApiClientError',
      code: 'INTERNAL',
      message: 'Admins only',
      status: 403,
      details: undefined,
    });
  });

  it('uses a message that came without a code', async () => {
    stubFetch(answer(500, { error: { message: 'Export is off' } }));
    expect(seen(await thrown(call()))).toMatchObject({
      code: 'INTERNAL',
      message: 'Export is off',
      status: 500,
    });
  });

  it('keeps an empty server message', async () => {
    stubFetch(answer(500, { error: { code: 'INTERNAL', message: '' } }));
    expect(seen(await thrown(call()))).toMatchObject({ code: 'INTERNAL', message: '', status: 500 });
  });

  it.each([
    ['a 401 that is not JSON', 401, '<html></html>'],
    ['a 429 with retry-after', 429, 'Too Many Requests'],
    ['an empty body', 500, ''],
    ['an empty object', 500, {}],
    ['JSON null', 500, null],
    ['an error with no message', 500, { error: { code: 'INTERNAL' } }],
    ['a null message', 500, { error: { code: 'INTERNAL', message: null } }],
    ['the older string error', 403, { error: 'Not allowed' }],
  ])('%s gives the generic export message', async (_name, status, body) => {
    stubFetch(answer(status, body, { 'retry-after': '30' }));
    expect(seen(await thrown(call()))).toEqual({
      name: 'ApiClientError',
      code: 'INTERNAL',
      message: 'The export failed. Please try again.',
      status,
      details: undefined,
    });
  });

  it('a failed fetch is not wrapped', async () => {
    const failure = new TypeError('fetch failed');
    stubFetch(failure);
    expect(await thrown(call())).toBe(failure);
  });
});

describe('requestExport (import and export): a failed answer', () => {
  const call = () => requestExport(ORG, { boardId: 'b1', format: 'csv' });

  it('uses the server code and message, with no details', async () => {
    stubFetch(
      answer(422, {
        ok: false,
        error: { code: 'VALIDATION_FAILED', message: 'Pick a board', details: { issues: [] } },
      }),
    );
    expect(seen(await thrown(call()))).toEqual({
      name: 'ApiClientError',
      code: 'VALIDATION_FAILED',
      message: 'Pick a board',
      status: 422,
      details: undefined,
    });
  });

  it('reads the contract error without `ok` next to it', async () => {
    stubFetch(answer(429, { error: { code: 'RATE_LIMITED', message: 'Slow down' } }, { 'retry-after': '9' }));
    expect(seen(await thrown(call()))).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Slow down',
      status: 429,
    });
  });

  it('keeps a code and message next to a key the contract does not know', async () => {
    stubFetch(answer(409, { ok: false, error: { code: 'CONFLICT', message: 'Busy', hint: 'x' } }));
    expect(seen(await thrown(call()))).toMatchObject({ code: 'CONFLICT', message: 'Busy', status: 409 });
  });

  it.each([
    ['a 401 that is not JSON', 401, '<html></html>'],
    ['an empty body', 500, ''],
    ['an empty object', 500, {}],
    ['JSON null', 502, null],
    ['`ok: true` on a failed status', 500, { ok: true, data: 1 }],
  ])('%s gives the generic export message with INTERNAL', async (_name, status, body) => {
    stubFetch(answer(status, body));
    expect(seen(await thrown(call()))).toEqual({
      name: 'ApiClientError',
      code: 'INTERNAL',
      message: "Couldn't export this board.",
      status,
      details: undefined,
    });
  });

  it('the older string error keeps its message', async () => {
    stubFetch(answer(403, { error: 'Not allowed' }));
    expect(seen(await thrown(call()))).toEqual({
      name: 'ApiClientError',
      code: 'FORBIDDEN',
      message: 'Not allowed',
      status: 403,
      details: undefined,
    });
  });

  it('a failed fetch is a network error with status 0', async () => {
    stubFetch(new TypeError('fetch failed'));
    expect(seen(await thrown(call()))).toEqual({
      name: 'ApiClientError',
      code: 'NETWORK_ERROR',
      message: 'Network error. Check your connection and try again.',
      status: 0,
      details: undefined,
    });
  });
});

describe('uploadForParse (import and export): a failed answer', () => {
  /** The least of XMLHttpRequest the upload uses. `finish` plays the answer. */
  class FakeXhr {
    static last: FakeXhr | undefined;
    status = 0;
    responseText = '';
    withCredentials = false;
    readonly upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    onload: (() => void) | null = null;
    open(): void {}
    setRequestHeader(): void {}
    abort(): void {
      this.onabort?.();
    }
    send(): void {
      FakeXhr.last = this;
    }
    finish(status: number, body: unknown): void {
      this.status = status;
      this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
      this.onload?.();
    }
  }

  function upload(signal?: AbortSignal) {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const promise = uploadForParse(ORG, new File(['a,b'], 'rows.csv'), undefined, signal);
    const xhr = FakeXhr.last;
    if (!xhr) throw new Error('The upload was not sent');
    return { promise, xhr };
  }

  it('passes on the contract error: code, message, status and details', async () => {
    const { promise, xhr } = upload();
    xhr.finish(413, {
      ok: false,
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'The file is too big', details: { maxBytes: 5 } },
    });
    expect(seen(await thrown(promise))).toEqual({
      name: 'ApiClientError',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'The file is too big',
      status: 413,
      details: { maxBytes: 5 },
    });
  });

  it.each([
    ['a proxy page', 502, '<html></html>'],
    ['an empty body', 500, ''],
    ['a 401 that is not JSON', 401, 'Unauthorized'],
  ])('%s is an unexpected response with its own message', async (_name, status, body) => {
    const { promise, xhr } = upload();
    xhr.finish(status, body);
    expect(seen(await thrown(promise))).toEqual({
      name: 'ApiClientError',
      code: 'INVALID_RESPONSE',
      message: 'The server sent back something unexpected. Try uploading the file again.',
      status,
      details: undefined,
    });
  });

  it.each([
    ['an empty object', {}],
    ['`error: null`', { ok: false, error: null }],
    ['JSON null', null],
  ])('%s rejects as an unexpected response, so the upload does not hang (F-159)', async (_name, body) => {
    const { promise, xhr } = upload();
    xhr.finish(500, body);
    expect(seen(await thrown(promise))).toEqual({
      name: 'ApiClientError',
      code: 'INVALID_RESPONSE',
      message: 'The server sent back something unexpected. Try uploading the file again.',
      status: 500,
      details: undefined,
    });
  });

  it('a network failure is a network error with status 0', async () => {
    const { promise, xhr } = upload();
    xhr.onerror?.();
    expect(seen(await thrown(promise))).toEqual({
      name: 'ApiClientError',
      code: 'NETWORK_ERROR',
      message: 'Network error. Check your connection and try again.',
      status: 0,
      details: undefined,
    });
  });

  it('an abort rejects with the abort, not a client error', async () => {
    const controller = new AbortController();
    const { promise } = upload(controller.signal);
    controller.abort();
    const error = await thrown(promise);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe('AbortError');
  });

  it('resolves with the data', async () => {
    const { promise, xhr } = upload();
    xhr.finish(200, { ok: true, data: { fileId: 'f1' } });
    await expect(promise).resolves.toEqual({ fileId: 'f1' });
  });
});
