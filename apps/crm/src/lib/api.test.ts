import { readApiError } from '@kitstak/contracts/api-error';
import { describe, expect, it } from 'vitest';
import { ApiClientError, apiFailure } from './api';

describe('ApiClientError kind and recovery', () => {
  it.each([
    [400, 'invalid', 'fix_input'],
    [401, 'unauthenticated', 'sign_in'],
    [402, 'plan', 'change_plan'],
    [403, 'forbidden', 'none'],
    [404, 'not_found', 'none'],
    [409, 'conflict', 'reload'],
    [422, 'invalid', 'fix_input'],
    [429, 'rate_limited', 'retry_later'],
    [500, 'internal', 'retry_later'],
    [502, 'unavailable', 'retry_later'],
  ] as const)('a %i is %s, and the next step is %s', (status, kind, recovery) => {
    const error = apiFailure(status, { ok: false, error: { code: 'BAD_REQUEST', message: 'No' } });
    expect(error.kind).toBe(kind);
    expect(error.recovery).toBe(recovery);
    const read = readApiError(status, { error: { code: 'BAD_REQUEST', message: 'No' } });
    expect({ kind: error.kind, recovery: error.recovery }).toEqual({
      kind: read.kind,
      recovery: read.recovery,
    });
  });

  it('no answer at all (status 0) is unavailable: try again later', () => {
    const error = new ApiClientError('NETWORK_ERROR', 'Network error.', 0);
    expect(error.kind).toBe('unavailable');
    expect(error.recovery).toBe('retry_later');
  });

  it('an error built by hand has them too, from its status', () => {
    const error = new ApiClientError('INVALID_RESPONSE', 'Unexpected response from the server.', 401);
    expect(error.kind).toBe('unauthenticated');
    expect(error.recovery).toBe('sign_in');
  });

  it('they are getters: a spread, the keys and JSON of the error do not show them', () => {
    const error = apiFailure(404, { ok: false, error: { code: 'NOT_FOUND', message: 'Gone' } });
    expect(Object.keys(error).sort()).toEqual(['code', 'details', 'name', 'status']);
    expect({ ...error }).not.toHaveProperty('kind');
    expect({ ...error }).not.toHaveProperty('recovery');
    expect(JSON.stringify(error)).toBe(
      JSON.stringify({ name: 'ApiClientError', code: 'NOT_FOUND', status: 404 }),
    );
    expect(Object.getOwnPropertyNames(error)).not.toContain('kind');
  });
});

describe('apiFailure', () => {
  it('gives the contract error as the reader reads it', () => {
    const body = { ok: false, error: { code: 'CONFLICT', message: 'Changed', details: { by: 'u1' } } };
    const error = apiFailure(409, body);
    const read = readApiError(409, body);
    expect(error).toBeInstanceOf(ApiClientError);
    expect([error.code, error.message, error.status, error.details]).toEqual([
      read.code,
      read.message,
      read.status,
      read.details,
    ]);
  });

  it('passes on an `error` the reader does not accept, as this client always did', () => {
    const error = apiFailure(409, { ok: false, error: { code: 'CONFLICT', message: 'Changed', hint: 'x' } });
    expect([error.code, error.message]).toEqual(['CONFLICT', 'Changed']);
  });
});
